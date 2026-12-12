import {expect, it} from 'vitest'
import {pageNode} from './HwpView'

it('keeps a page\'s drawing, drops scripts, and names its clip paths apart from other pages\'', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><defs><clipPath id="clip0"><rect width="10" height="10"/></clipPath></defs>'
    + '<g clip-path="url(#clip0)"><text x="1" y="9" font-family="함초롬바탕">결과 보고</text></g><script>alert(1)</script><rect onclick="alert(2)" width="5" height="5"/></svg>'
  const host = document.createElement('div')
  host.append(pageNode(svg, 'hwp1-p0-'), pageNode(svg, 'hwp1-p1-'))
  expect(host.querySelectorAll('svg')).toHaveLength(2)
  expect(host.querySelector('script')).toBeNull()
  expect(host.querySelector('[onclick]')).toBeNull()
  expect([...host.querySelectorAll('clipPath')].map(c => c.id)).toEqual(['hwp1-p0-clip0', 'hwp1-p1-clip0'])
  expect([...host.querySelectorAll('g')].map(g => g.getAttribute('clip-path'))).toEqual(['url(#hwp1-p0-clip0)', 'url(#hwp1-p1-clip0)'])
  expect(host.querySelector('text')?.textContent).toBe('결과 보고')
})
