import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, it, vi} from 'vitest'
import {ErrorBoundary} from './ErrorBoundary'

it('shows a view that failed to draw in its own place, tells the server once, and draws it again', () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const sent = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(new Response('{"ok":true}')))
  vi.stubGlobal('fetch', sent)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let broken = true
  const View = () => { if (broken) throw new TypeError('pages is undefined'); return createElement('p', null, 'drawn') }
  const host = document.createElement('div'), root = createRoot(host)
  const page = () => createElement('div', null,
    createElement('span', null, 'sidebar'),
    createElement(ErrorBoundary, {where: 'file hwp', children: createElement(View)}))

  act(() => root.render(page()))
  expect(host.textContent).toContain('sidebar')
  expect(host.textContent).toContain('이 화면을 그리다 오류가 났습니다.')
  expect(host.querySelector('.crash-message')?.textContent).toBe('pages is undefined')
  expect(sent).toHaveBeenCalledTimes(1)
  const [url, init] = sent.mock.calls[0]
  expect(url).toBe('/api/client-error')
  expect(JSON.parse(init.body as string)).toMatchObject({where: 'file hwp', message: 'TypeError: pages is undefined'})

  // The same error again isn't sent again; 다시 그리기 draws the view anew.
  act(() => host.querySelector<HTMLButtonElement>('.crash-actions .btn')!.click())
  expect(sent).toHaveBeenCalledTimes(1)
  broken = false
  act(() => host.querySelector<HTMLButtonElement>('.crash-actions .btn')!.click())
  expect(host.textContent).toContain('drawn')

  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
