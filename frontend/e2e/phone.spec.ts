import {expect, test, type Page} from '@playwright/test'

test.skip(({hasTouch, isMobile}) => !hasTouch || !isMobile, 'a phone only')
test.beforeEach(async ({page}) => { await page.goto('/e2e/phone-fixture.html') })

/** A finger as the browser itself takes it, so touch-action has its say. */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const cdp = await page.context().newCDPSession(page), steps = 8
  const at = (i: number) => [{x: from[0] + (to[0] - from[0]) * i / steps, y: from[1] + (to[1] - from[1]) * i / steps}]
  await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: at(0)})
  for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: at(i)}); await page.waitForTimeout(16) }
  await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []})
}
const middle = async (page: Page, selector: string): Promise<[number, number]> => { const box = (await page.locator(selector).first().boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2] }

test('the list of tabs comes up whole, without the keyboard, and goes down with a finger', async ({page}) => {
  await page.locator('.phone-tab-name').tap()
  const sheet = page.locator('.tab-sheet'), height = page.viewportSize()!.height
  await expect.poll(async () => { const box = (await sheet.boundingBox())!; return Math.abs(box.y + box.height - height) }).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT')
  expect((await sheet.boundingBox())!.height).toBeLessThanOrEqual(height * .87)
  const [x, y] = await middle(page, '.slide-grab')
  await drag(page, [x - 60, y], [x - 60, y + 320])
  await expect(sheet).toHaveCount(0)
})

test('closing files one after another keeps the next × under the finger', async ({page}) => {
  await page.locator('.phone-tab-name').tap(); await page.waitForTimeout(400)
  const row = page.locator('.tab-sheet-row').nth(3), before = (await row.boundingBox())!.y
  await row.locator('.tab-sheet-close').tap(); await page.waitForTimeout(300)
  await expect(page.locator('.tab-sheet-row')).toHaveCount(15)
  expect(Math.abs((await page.locator('.tab-sheet-row').nth(3).boundingBox())!.y - before)).toBeLessThanOrEqual(1)
})

test('a swipe over the name turns to the next tab, and the way back is one tap', async ({page}) => {
  const [x, y] = await middle(page, '.phone-tab-name')
  await drag(page, [x + 70, y], [x - 70, y]); await expect(page.locator('output')).toHaveText('terminal:2')
  await expect(page.locator('.tab-sheet')).toHaveCount(0)
  // 90 ms after the swipe the touch reached the button and Chromium made no click of it; no finger is that quick.
  await page.waitForTimeout(400)
  await page.locator('.phone-tab-back').tap(); await expect(page.locator('output')).toHaveText('terminal:1')
})

test('the side panel follows a finger back out and leaves scrolling to its list', async ({page}) => {
  await page.locator('.open-files-panel').tap(); await page.waitForTimeout(400)
  const panel = page.locator('.slide.from-left')
  expect((await panel.boundingBox())!.x).toBe(0)
  await drag(page, [150, 500], [150, 250]); await page.waitForTimeout(300)
  expect(await panel.locator('div').first().evaluate(el => el.scrollTop)).toBeGreaterThan(50)
  await drag(page, [260, 400], [60, 405]); await expect(panel).toHaveCount(0)
})
