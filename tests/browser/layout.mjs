import assert from 'node:assert/strict'

/** Set the window size. The page reacts to the new size in its next frame. */
export async function resize(page, width, height) {
  await page.setViewportSize({ width, height })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
}

/** The brand and each control stay in the window and clear of each other, in seven window sizes. */
export async function layouts(page) {
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [844, 390],
    [568, 320],
    [390, 844],
    [320, 568],
    [768, 1024],
  ]) {
    await resize(page, width, height)
    const problems = await page.evaluate(() => {
      const report = []
      const box = (q) => document.querySelector(q).getBoundingClientRect()
      const buttons = [
        '.identity',
        '#open',
        '#export',
        '#about',
        '#github',
        '#previous',
        '#play',
        '#next',
        '#score',
        '#speed',
        '#camera',
        '#roll',
        '#hands',
        '#mute',
        '#frame',
        '#full',
        '#seek',
      ].filter((q) => getComputedStyle(document.querySelector(q)).display !== 'none')
      for (const [i, selector] of buttons.entries()) {
        const rect = box(selector)
        if (
          rect.left < -0.1 ||
          rect.top < -0.1 ||
          rect.right > innerWidth + 0.1 ||
          rect.bottom > innerHeight + 0.1
        )
          report.push(selector + ' outside viewport')
        for (const other of buttons.slice(i + 1)) {
          const b = box(other)
          if (
            rect.right > b.left + 1 &&
            rect.left < b.right - 1 &&
            rect.top < b.bottom - 1 &&
            rect.bottom > b.top + 1
          )
            report.push(selector + ' overlaps ' + other)
        }
      }
      // A wide window shows the picture at its full height. A tall window shows the full width.
      const scene = box('#scene')
      if (innerWidth < innerHeight) {
        if (scene.width > innerWidth + 0.1) report.push('cropped piano')
      } else if (Math.abs(scene.height - innerHeight) > 1) report.push('piano not at full height')
      if (innerWidth < innerHeight && box('#scene').bottom > box('#score').top + 1)
        report.push('title over piano')
      return report
    })
    assert.deepEqual(problems, [], width + 'x' + height + ' ' + problems.join(', '))
  }
  await resize(page, 1280, 720)
}
