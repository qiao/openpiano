import assert from 'node:assert/strict'

const controls = [
  '#previous',
  '#play',
  '#next',
  '#score',
  '.timeline',
  '#speed',
  '#camera',
  '#roll',
  '#hands',
].concat(['#mute', '#frame', '#full', '#open', '#export', '#about', '.identity'])
const sizes = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
]

/** In the full-screen state, each control that shows is fully in the window. */
export async function checkFullScreen(browser, url) {
  for (const viewport of sizes) {
    const page = await browser.newPage({ viewport })
    const state = viewport.width + ' by ' + viewport.height
    try {
      await page.goto(url)
      await page.waitForFunction(() => !document.querySelector('#play').disabled)
      await page.keyboard.press('f')
      await page.waitForSelector('#player.wide')
      const outside = await page.evaluate((controls) => {
        const outside = []
        for (const selector of controls) {
          const control = document.querySelector(selector)
          if (getComputedStyle(control).display === 'none') continue
          const box = control.getBoundingClientRect()
          const inside =
            box.width > 0 &&
            box.left >= 0 &&
            box.top >= 0 &&
            box.right <= innerWidth + 0.5 &&
            box.bottom <= innerHeight + 0.5
          if (!inside) outside.push(selector)
        }
        return outside
      }, controls)
      assert.deepEqual(outside, [], state + ': these controls are not fully in the window.')
      assert.ok(await page.isVisible('#full'), state + ': the full-screen button is hidden.')
      const width = await page.evaluate(() => document.documentElement.scrollWidth)
      assert.equal(width, viewport.width, state + ': the page is wider than the window.')
      // The button is in reach, thus a person without a keyboard can leave the state.
      await page.click('#full')
      await page.waitForSelector('#player:not(.wide)')
    } finally {
      await page.close()
    }
  }
}
