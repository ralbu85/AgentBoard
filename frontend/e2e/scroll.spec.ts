import {expect, test, type Page} from '@playwright/test'

test.skip(({hasTouch}) => !!hasTouch, 'a mouse only')
const message = (n: number) => ({id: `${n * 100}:0`, kind: 'message', role: 'assistant', text: `메시지 ${n}\n\n${'문장이 이어집니다. '.repeat(40)}`, timestamp: ''})
let added: object[]
test.beforeEach(async ({page}) => {
  added = []
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (!/\/api\/conversations\/fixture$/.test(url.pathname)) return route.fulfill({json: {files: {}}})
    const page = {available: true, source: 'claude:a', choices: [], before: null}
    const after = url.searchParams.get('after'), before = url.searchParams.get('before')
    if (after) return route.fulfill({json: {...page, end: 9000 + added.length, entries: Number(after) < 9000 + added.length ? added : []}})
    const from = before ? 0 : 20
    return route.fulfill({json: {...page, end: 9000, before: before ? null : 2000, entries: Array.from({length: 20}, (_, i) => message(from + i))}})
  })
  await page.goto('/e2e/scroll-fixture.html')
  await expect(page.locator('article')).toHaveCount(20)
})

/** Where a view stood in each of the next frames. */
const watch = (page: Page, selector: string, ms = 700) => page.evaluate(([selector, ms]) => new Promise<number[]>(done => {
  const el = document.querySelector(selector as string)!, at: number[] = [], until = performance.now() + (ms as number)
  const look = () => { at.push(el.scrollTop); if (performance.now() < until) requestAnimationFrame(look); else done(at) }
  look()
}), [selector, ms] as const)
const over = async (page: Page, selector: string) => { const box = (await page.locator(selector).boundingBox())!; await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2) }
const gap = (page: Page) => page.locator('.conversation-scroll').evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))

test('the wheel over the input card moves the conversation, evenly', async ({page}) => {
  await expect.poll(() => gap(page)).toBeLessThanOrEqual(1)
  await page.waitForTimeout(1100)
  await over(page, '.input-card')
  const seen = watch(page, '.conversation-scroll')
  await page.mouse.wheel(0, -100)
  const at = await seen
  expect(at[0] - at[at.length - 1]).toBeCloseTo(100, -1)
  expect(new Set(at.map(Math.round)).size).toBeGreaterThan(4)
})

test('a new message is glided to at the end, and leaves a reader who went up alone', async ({page}) => {
  await page.waitForTimeout(1100)
  added = [message(100)]
  await expect(page.locator('article')).toHaveCount(21, {timeout: 6000})
  await expect.poll(() => gap(page)).toBeLessThanOrEqual(1)
  await over(page, '.conversation-scroll'); await page.mouse.wheel(0, -60); await page.waitForTimeout(500)
  const top = await page.locator('.conversation-scroll').evaluate(el => el.scrollTop)
  added = [message(100), message(101)]
  await expect(page.locator('article')).toHaveCount(22, {timeout: 6000})
  await page.waitForTimeout(400)
  expect(Math.abs(await page.locator('.conversation-scroll').evaluate(el => el.scrollTop) - top)).toBeLessThanOrEqual(1)
  await expect(page.locator('.conversation-view .scroll-bottom-btn')).toContainText('새 메시지')
})

test('earlier messages come by themselves and what was read stays in its place', async ({page}) => {
  await over(page, '.conversation-scroll')
  for (let i = 0; i < 40 && await page.locator('article').count() === 20; i++) { await page.mouse.wheel(0, -500); await page.waitForTimeout(60) }
  await expect(page.locator('article')).toHaveCount(40)
  // Put in above: the message that was first is not at the top now, and nothing had to be pressed.
  expect(await page.locator('.conversation-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(200)
})

test('a notch moves the terminal evenly and it comes to rest on a row', async ({page}) => {
  await page.getByRole('button', {name: '터미널', exact: true}).click()
  await page.evaluate(() => (window as any).fixture.output(400))
  await expect(page.locator('.xterm-rows')).toContainText('row 439')
  await over(page, '.terminal-container')
  const seen = watch(page, '.xterm-viewport')
  await page.mouse.wheel(0, -100)
  const at = await seen
  expect(new Set(at.map(Math.round)).size).toBeGreaterThan(4)
  expect(await page.locator('.xterm-screen').evaluate(el => el.style.transform)).toBe('')
  // More output below: the rows being read stay, and are not drawn anew.
  const first = () => page.locator('.xterm-rows > div').first().textContent()
  const reading = await first()
  await page.evaluate(() => (window as any).fixture.output(460)); await page.waitForTimeout(400)
  expect(await first()).toBe(reading)
})
