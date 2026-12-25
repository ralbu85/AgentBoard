import {expect, test} from '@playwright/test'

/** A PDF of blank pages, portrait or a slide's shape. */
function pdf(count: number, width: number, height: number) {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${count}/Kids[${Array.from({length: count}, (_, i) => `${i + 3} 0 R`).join(' ')}]>>`,
    ...Array.from({length: count}, () => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${width} ${height}]>>`)]
  let out = '%PDF-1.4\n'
  const at = objects.map((body, i) => { const from = out.length; out += `${i + 1} 0 obj${body}endobj\n`; return from })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

test('← → turn the pages of the PDF in view, however it was opened, and the tab strip keeps its own', async ({page}) => {
  test.skip(test.info().project.name === 'phone', 'a phone has no arrow keys')
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (url.pathname !== '/api/file-raw') return route.fulfill({status: 404, json: {}})
    return route.fulfill({contentType: 'application/pdf', body: url.searchParams.get('path') === '/w/a.pdf' ? pdf(6, 595, 842) : pdf(6, 960, 540)})
  })
  await page.goto('/e2e/keys-fixture.html')
  const at = page.locator('.doc-page-input'), shown = page.locator('[role=tab][aria-selected=true]')
  await expect(at).toHaveValue('1')
  await page.keyboard.press('ArrowRight')
  await expect(at).toHaveValue('2')
  // ↓ scrolls a page taller than the view.
  await page.keyboard.press('ArrowDown')
  await expect(at).toHaveValue('2')
  // Opened by its tab: the arrows are the PDF's, not the strip's.
  await page.locator('[role=tab]', {hasText: 'b.pdf'}).click()
  await expect(shown).toContainText('b.pdf')
  await expect(at).toHaveValue('1')
  await page.keyboard.press('ArrowRight')
  await expect(at).toHaveValue('2')
  await expect(shown).toContainText('b.pdf')
  // Its tab clicked again, and a slide that shows whole turns with ↓ too.
  await page.locator('[role=tab]', {hasText: 'b.pdf'}).click()
  await page.keyboard.press('ArrowDown')
  await expect(at).toHaveValue('3')
  // Opened from a list, and after a button of the toolbar.
  await page.locator('.listed', {hasText: 'a.pdf'}).click()
  await expect(shown).toContainText('a.pdf')
  await expect(at).toHaveValue('2')
  await page.keyboard.press('ArrowRight')
  await expect(at).toHaveValue('3')
  await page.getByRole('button', {name: '이전 페이지'}).click()
  await page.keyboard.press('ArrowLeft')
  await expect(at).toHaveValue('1')
  // Typing keeps its arrows, and a tab reached with the keyboard walks the strip.
  await page.locator('#talk').click()
  await page.keyboard.press('ArrowRight')
  await expect(at).toHaveValue('1')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')   // the list's two buttons, then the open tab
  await expect(shown).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(shown).toContainText('b.pdf')
  await page.keyboard.press('ArrowLeft')
  await expect(shown).toContainText('a.pdf')
  await expect(at).toHaveValue('1')
})
