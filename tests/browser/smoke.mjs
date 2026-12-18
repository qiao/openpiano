import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { checkAgent } from './agent.mjs'
import { checkBrand } from './brand.mjs'
import { checkFullScreen } from './full.mjs'
import { checkKeyEdge } from './key-edge.mjs'
import { checkHandLight } from './hand-light.mjs'
import { checkMcp } from './mcp.mjs'
import { closePanels, selectCamera } from './menu.mjs'
import { checkShifts, checkTallShifts, watchShifts } from './shift.mjs'
import { checkLibrary } from './library.mjs'
import { layouts } from './layout.mjs'

// A single C4 for 480 ticks at the default tempo. The file has no title.
const events = [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0]
const midi = [
  ...Buffer.from('MThd'),
  0,
  0,
  0,
  6,
  0,
  0,
  0,
  1,
  1,
  224,
  ...Buffer.from('MTrk'),
  0,
  0,
  0,
  events.length,
  ...events,
]

// The checks of the picture use the notes of this piece. The app does not include it.
const rain = [...readFileSync(new URL('../fixtures/after-rain.mid', import.meta.url))]

async function drop(page, bytes, name) {
  const transfer = await page.evaluateHandle(
    ({ bytes, name }) => {
      const items = new DataTransfer()
      items.items.add(new File([new Uint8Array(bytes)], name, { type: 'audio/midi' }))
      return items
    },
    { bytes, name },
  )
  await page.dispatchEvent('body', 'dragover', { dataTransfer: transfer })
  assert.ok(await page.isVisible('#drop'))
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer })
  await transfer.dispose()
  await page.waitForFunction(() => !document.querySelector('#play').disabled)
  assert.ok(await page.isHidden('#drop'))
}

/** The overhead camera shows every key, including those under the hands. */
async function checkLive(page) {
  const seek = await page.inputValue('#seek')
  const title = await page.textContent('#title')
  const notes = () => page.textContent('#liveNotes')
  await page.click('#live')
  await page.waitForSelector('#busy', { state: 'hidden' })
  assert.equal(await page.locator('#keyGuide kbd').count(), 19)
  const idle = await notes()
  await page.keyboard.down('l')
  await page.keyboard.down('w')
  await page.keyboard.down('w')
  assert.equal(await notes(), 'B3 · D4')
  assert.ok(await page.isHidden('#library'))
  assert.equal(await page.getAttribute('#frame', 'aria-pressed'), 'false')
  await page.keyboard.up('w')
  assert.equal(await notes(), 'B3')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.keyboard.up('l')
  assert.equal(await notes(), idle)

  // White key, black key and wooden action at 1280 × 720.
  for (const [x, y, pitch] of [
    [586, 488, 'C4'],
    [620, 410, 'Eb4'],
    [400, 300, idle],
  ]) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    assert.equal(await notes(), pitch)
    await page.mouse.move(640, 200)
    await page.mouse.up()
    assert.equal(await notes(), idle)
  }
  await page.keyboard.press('Escape')
  assert.ok(await page.isHidden('#keyGuide'))
  assert.equal(await page.inputValue('#seek'), seek)
  assert.equal(await page.textContent('#title'), title)
}

async function check(page, origin) {
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('response', (res) => {
    if (res.status() >= 400) issues.push(res.status() + ' ' + res.url())
  })
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    if (url.origin !== origin || r.method() !== 'GET')
      issues.push('Unexpected request to ' + url.origin)
  })
  await watchShifts(page)
  // The page selects one of the popular pieces by chance. Small numbers always give the first
  // one. The numbers stay different, because three.js makes its identifiers from them.
  await page.addInitScript(() => {
    const random = Math.random
    Math.random = () => random() / 100
  })
  await page.goto(origin + '/?mcp=off')
  await page.waitForFunction(() => !document.querySelector('#play').disabled)
  // The header and the title of the page show the name of the app.
  assert.equal((await page.textContent('.identity')).trim(), 'OpenPiano')
  assert.equal(await page.title(), 'Ludwig van Beethoven - Für Elise · OpenPiano')
  // The first piece shows with its composer, and no part of the page moves during the load.
  assert.equal(await page.textContent('#title'), 'Für Elise')
  assert.equal(await page.textContent('#composer'), 'Ludwig van Beethoven')
  await checkShifts(page)
  // The piece does not start to play.
  assert.equal(await page.getAttribute('#play', 'aria-label'), 'Play')
  assert.equal((await page.textContent('#angleName')).trim(), 'Auto')
  assert.equal(await page.inputValue('#seek'), '0')
  assert.match(await page.textContent('#caption'), /^Ludwig van Beethoven · 2:47 · /)
  assert.equal(await page.textContent('#credit'), 'MIDI by Bernd Krueger · CC BY-SA 3.0 DE')
  await drop(page, rain, 'After Rain.mid')
  assert.equal(await page.textContent('#title'), 'After Rain')
  assert.equal(await page.textContent('#credit'), '')
  await page.click('#camera')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await page.textContent('#angleName'), 'Treble')
  assert.equal(await page.getAttribute('#camera', 'aria-label'), 'Camera: Treble')
  await page.keyboard.press('Escape')
  assert.ok(await page.isHidden('#cameras'))
  await page.keyboard.press('c')
  assert.equal(await page.textContent('#angleName'), 'Bass')
  assert.equal(await page.textContent('#notice'), 'Camera: Bass')
  await checkKeyEdge(page)
  await selectCamera(page, 'intimate')
  await closePanels(page)
  await checkHandLight(page)
  await layouts(page)
  // The picture is as high as the window, or it transitions to a 21:9 cinematic frame with HUD inside.
  assert.equal((await page.textContent('#frame')).trim(), 'Cinematic')
  const shape = () =>
    page.evaluate(() => {
      const box = document.querySelector('#scene').getBoundingClientRect()
      const header = document.querySelector('header').getBoundingClientRect()
      const transport = document.querySelector('.transport').getBoundingClientRect()
      return {
        share: box.height / innerHeight,
        ratio: box.width / box.height,
        scene: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
        header: { top: header.top, bottom: header.bottom, left: header.left, right: header.right },
        transport: {
          top: transport.top,
          bottom: transport.bottom,
          left: transport.left,
          right: transport.right,
        },
      }
    })
  let state = await shape()
  assert.ok(
    Math.abs(state.share - 1) < 0.01 && Math.abs(state.ratio - 16 / 9) < 0.01,
    'full height',
  )
  await page.click('#frame')
  await page.waitForFunction(
    () => !document.querySelector('#player').classList.contains('cinema-animating'),
  )
  state = await shape()
  assert.ok(state.share < 0.8 && Math.abs(state.ratio - 21 / 9) < 0.01, 'cinematic frame')
  assert.ok(state.header.top >= state.scene.top - 1, 'header sits inside top of cinematic frame')
  assert.ok(
    state.transport.bottom <= state.scene.bottom + 1,
    'transport sits inside bottom of cinematic frame',
  )
  assert.ok(state.header.bottom < state.transport.top, 'header clears transport inside frame')
  assert.equal(await page.getAttribute('#frame', 'aria-pressed'), 'true')
  await page.keyboard.press('w')
  await page.waitForFunction(
    () => !document.querySelector('#player').classList.contains('cinema-animating'),
  )
  state = await shape()
  assert.ok(state.header.top <= 1, 'header returns to viewport top')
  assert.ok(state.transport.bottom >= 719, 'transport returns to viewport bottom')
  assert.equal(await page.getAttribute('#frame', 'aria-pressed'), 'false')
  // The hands button removes the performer from the picture and puts the performer back.
  const picture = () =>
    page.evaluate(() => {
      const copy = document.createElement('canvas')
      copy.width = 320
      copy.height = 180
      const ctx = copy.getContext('2d', { willReadFrequently: true })
      ctx.drawImage(document.querySelector('#scene'), 0, 0, 320, 180)
      return [...ctx.getImageData(0, 0, 320, 180).data]
    })
  /** The share of the pixels that have a clear difference between two pictures. */
  const change = (a, b) => {
    let count = 0
    for (let i = 0; i < a.length; i += 4)
      if (
        Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) >
        60
      )
        count++
    return count / (a.length / 4)
  }
  const shown = await picture()
  await page.click('#hands')
  assert.equal(await page.getAttribute('#hands', 'aria-pressed'), 'false')
  const hidden = change(shown, await picture())
  assert.ok(hidden > 0.02, 'The hands stay in view: ' + hidden)
  await page.keyboard.press('h')
  assert.equal(await page.getAttribute('#hands', 'aria-pressed'), 'true')
  const back = change(shown, await picture())
  assert.ok(back < 0.002, 'The hands did not come back: ' + back)
  await page.click('#speed')
  assert.ok(await page.isHidden('#cameras'))
  await page.click('[data-key="1.5"]')
  assert.equal(await page.textContent('#rateName'), '1.5×')
  await closePanels(page)
  await page.click('#mute')
  assert.equal(await page.inputValue('#volume'), '0')
  await page.keyboard.press('m')
  assert.equal(await page.inputValue('#volume'), '0.85')
  // A click on the picture does not start the play and does not stop it.
  const still = await page.inputValue('#seek')
  await page.mouse.click(640, 300)
  await page.waitForTimeout(300)
  assert.equal(await page.getAttribute('#play', 'aria-label'), 'Play')
  assert.equal(await page.inputValue('#seek'), still)
  await page.click('#play')
  await page.waitForFunction(() => Number(document.querySelector('#seek').value) > 0.2)
  await page.mouse.click(640, 300)
  await page.waitForTimeout(300)
  assert.equal(await page.getAttribute('#play', 'aria-label'), 'Pause')
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('#screen')).cursor),
    'auto',
  )
  await checkBrand(page)
  await page.click('#play')
  await page.keyboard.press('ArrowRight')
  assert.ok(Number(await page.inputValue('#seek')) >= 5)
  await checkLive(page)
  await page.click('#previous')
  assert.equal(await page.inputValue('#seek'), '0')
  assert.equal(await page.textContent('#title'), 'After Rain')
  if (await page.isVisible('#export')) {
    await page.click('#export')
    await page.click('#options button[type=submit]')
    await page.waitForSelector('#cancel')
    await page.click('#cancel')
    await page.waitForSelector('#movie', { state: 'hidden' })
  }
  await checkLibrary(page)
  await drop(page, midi, 'A single note.mid')
  assert.equal(await page.textContent('#title'), 'A single note')
  assert.ok(await page.isHidden('#composer'))
  assert.match(await page.textContent('#caption'), /1 note$/)
  await drop(page, [0, 1, 2], 'Damaged.mid')
  assert.match(await page.textContent('#notice'), /Standard MIDI/)
  assert.equal(await page.textContent('#title'), 'A single note')
  let video = null
  if (await page.isVisible('#export')) {
    await page.click('#export')
    const width = process.env.PIANIST_TEST_WIDTH || '1280'
    await page.selectOption('#resolution', width)
    await page.selectOption('#fps', process.env.PIANIST_TEST_FPS || '24')
    await page.click('#options button[type=submit]')
    await page.waitForFunction(
      () => !document.querySelector('#save').hidden || !document.querySelector('#movie').open,
      null,
      { timeout: 120000 },
    )
    assert.ok(await page.isVisible('#save'), await page.textContent('#notice'))
    const download = page.waitForEvent('download')
    await page.click('#save')
    const file = await download
    assert.equal(await file.failure(), null)
    assert.match(file.suggestedFilename(), /^A single note\.(mp4|webm)$/)
    if (process.env.PIANIST_TEST_SAVE) await file.saveAs(process.env.PIANIST_TEST_SAVE)
    video = await page.evaluate(async () => {
      const test = document.createElement('video')
      test.src = document.querySelector('#save').href
      test.muted = true
      await new Promise((ok, bad) => {
        test.onloadeddata = ok
        test.onerror = bad
      })
      return { width: test.videoWidth, height: test.videoHeight, length: test.duration }
    })
    assert.equal(video.width, Number(width))
    assert.equal(video.height, (Number(width) * 9) / 16)
    assert.ok(video.length > 1)
    await page.click('#cancel')
  }
  // The About dialog shows the current score and Open MIDI action. The list brings a built-in piece back.
  assert.equal((await page.textContent('#about')).trim(), 'About')
  await page.click('#about')
  assert.deepEqual(
    await page.$$eval('#details .buttons > *', (all) => all.map((b) => b.textContent)),
    ['Open MIDI'],
  )
  await page.click('#details .close')
  await page.click('#score')
  await page.fill('#find', 'liebestraum 3')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.querySelector('#title').textContent === 'Liebestraum No. 3',
  )
  await page.waitForSelector('#play[aria-label="Pause"]')
  await page.click('#play')
  // Opening a piece deep link directly loads that exact piece and preserves query parameters.
  await page.goto(origin + '/piece/141?mcp=off')
  await page.waitForFunction(
    () =>
      document.querySelector('#title').textContent === 'Clair de lune' &&
      !document.querySelector('#play').disabled,
  )
  assert.equal(new URL(page.url()).pathname, '/piece/141-clair-de-lune')
  assert.equal(new URL(page.url()).searchParams.get('mcp'), 'off')
  assert.deepEqual(issues, [])
  console.log('Passed browser checks', video)
}

const server = await preview({
  configFile: new URL('../../apps/web/vite.config.ts', import.meta.url).pathname,
  root: new URL('../../apps/web', import.meta.url).pathname,
  preview: { host: '127.0.0.1', port: 0, open: false },
})
let browser
try {
  browser = await chromium.launch({
    channel: process.env.PIANIST_CHROME || 'chrome',
    // WebMCP is behind a feature flag. A browser that does not know the flag ignores it.
    args: [
      '--enable-features=WebMCP',
      ...(process.platform === 'darwin'
        ? ['--ignore-gpu-blocklist', '--use-angle=metal', '--enable-gpu']
        : []),
    ],
  })
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  const page = await browser.newPage({ acceptDownloads: true })
  await check(page, origin)
  await checkTallShifts(browser, origin + '/?mcp=off')
  await checkFullScreen(browser, origin + '/?mcp=off')
  console.log(
    'An agent played the piano through ' + (await checkAgent(browser, origin + '/?mcp=off')),
  )
  await checkMcp(browser)
  console.log('An external MCP client played the piano through the WebSocket bridge')
} finally {
  await browser?.close()
  await server.close()
}
