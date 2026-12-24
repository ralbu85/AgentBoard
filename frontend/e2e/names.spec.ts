import {expect, test} from '@playwright/test'

test.beforeEach(async ({page}) => { await page.goto('/e2e/names-fixture.html') })

/** Each name: the room it has, what is drawn there and how wide that is, and how many lines it takes. */
const names = () => [...document.querySelectorAll<HTMLElement>('.cut-name')].map(name => {
  const probe = document.createElement('span'), {font, fontSize} = getComputedStyle(name)
  probe.style.cssText = 'position:fixed;white-space:pre'; probe.style.font = font; probe.textContent = name.dataset.cut || name.textContent
  document.body.append(probe)
  const drawn = probe.getBoundingClientRect().width
  probe.remove()
  return {text: name.textContent!, cut: name.dataset.cut || '', drawn, room: name.getBoundingClientRect().width, letter: parseFloat(fontSize), lines: Math.round((name.closest('.tree-label') || name).getBoundingClientRect().height / 20)}
})

test('a name on one line closes up around its …, with no gap and no letter cut through', async ({page}) => {
  await page.setViewportSize({width: 1366, height: 900})
  await expect.poll(async () => (await page.evaluate(names)).filter(name => name.cut).length).toBeGreaterThan(5)
  for (const {text, cut, drawn, room, letter, lines} of await page.evaluate(names)) {
    expect(lines).toBe(1)
    expect(drawn, cut || text).toBeLessThanOrEqual(room + 1)
    if (!cut) continue
    // Two letters and the … at most stay unused; what is left are the name's own two ends.
    expect(room - drawn, cut).toBeLessThan(letter * 2.2)
    const [head, end] = cut.split('…')
    expect(head.length && end.length && text.startsWith(head) && text.endsWith(end), cut).toBeTruthy()
  }
  // The size stands beside a name that leaves it room, and out of sight below one that doesn't.
  const sizes = await page.evaluate(() => [...document.querySelectorAll('.tree-size')].map(size => size.getBoundingClientRect().top < size.parentElement!.getBoundingClientRect().bottom))
  expect(sizes[0]).toBe(false)
  expect(sizes[sizes.length - 1]).toBe(true)
})

test('a large screen shows names whole, on the lines they take', async ({page}) => {
  await page.setViewportSize({width: 1920, height: 1000})
  await expect.poll(async () => (await page.evaluate(names)).filter(name => name.cut).length).toBe(1)   // the tab
  expect((await page.evaluate(names))[0].lines).toBeGreaterThan(1)
  await page.setViewportSize({width: 1366, height: 900})
  await expect.poll(async () => (await page.evaluate(names)).filter(name => name.cut).length).toBeGreaterThan(5)
})
