import {act,createElement} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {ConversationView,conversationHtml,conversationItems} from './ConversationView'

let container:HTMLDivElement,root:Root
beforeEach(()=>{
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true
  container=document.createElement('div');document.body.append(container);root=createRoot(container)
  vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}})
})
afterEach(()=>{act(()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.useRealTimers()})
it('renders safe Markdown without automatic remote image requests or unsafe links',()=>{
  const html=conversationHtml('![tracking](https://tracker.example/image) [unsafe](file:///root/secret) [safe](https://example.org) <script>bad()</script> <div style="background:url(https://tracker.example)">text</div> <svg><image href="https://tracker.example" /></svg>')
  const el=document.createElement('div');el.innerHTML=html
  expect(el.querySelector('img,script,iframe,svg,[style],[src],[srcset]')).toBeNull()
  const link=el.querySelector('a[href]') as HTMLAnchorElement
  expect(link.href).toBe('https://example.org/');expect(link.rel).toBe('noopener noreferrer')
})
it('lays math out with KaTeX\'s own styles and SVG, which the rest of a log loses',()=>{
  const el=document.createElement('div')
  el.innerHTML=conversationHtml('$\\frac{a}{b}$ 와 $\\sqrt{2}$ <span style="background:url(https://tracker.example)">t</span>')
  expect(el.querySelectorAll('.katex')).toHaveLength(2)
  expect(el.querySelector('.katex [style]')).not.toBeNull()
  expect(el.querySelector('.katex svg')).not.toBeNull()
  expect(el.querySelector(':not(.katex *)[style]')).toBeNull()
})
it('reads math as agents write it, and not dollar amounts, ranges or a table\'s cells',()=>{
  const tex=(text:string)=>{
    const el=document.createElement('div');el.innerHTML=conversationHtml(text)
    return [...el.querySelectorAll('.katex')].map(k=>`${k.parentElement?.classList.contains('katex-display')?'D:':''}${k.querySelector('annotation')?.textContent}`)
  }
  expect(tex('식은 $x_t$이고\n$$\nx_t = \\rho\n$$\n끝')).toEqual(['x_t','D:x_t = \\rho'])
  expect(tex('$$a$$ 와 \\(b\\) 그리고\n\\[\nc\n\\]')).toEqual(['D:a','b','D:c'])
  expect(tex('1. 출력:\n   $$\n   O = 1\n   $$\n2. 다음')).toEqual(['D:O = 1'])
  expect(tex('가격은 $5 그리고 $10, $1,000–$2,000, `$HOME`')).toEqual([])
  expect(tex('선속편향($\\pm$0.5 kn)')).toEqual(['\\pm'])
  expect(tex('| a | b |\n|---|---|\n| $|x|$ | $y$ |')).toEqual(['\\vert{}x\\vert{}','y'])
  const el=document.createElement('div');el.innerHTML=conversationHtml('1~3장, 2~3초, ~~지움~~')
  expect(el.innerHTML.trim()).toBe('<p>1~3장, 2~3초, <del>지움</del></p>')
})
it('does not silently select the latest conversation when ownership is unknown',async()=>{
  const fetcher=vi.fn(async()=>({ok:true,json:async()=>({available:false,entries:[],before:null,choices:[{key:'codex:id',provider:'codex',timestamp:'2026-10-04',id:'id'}]})}))
  vi.stubGlobal('fetch',fetcher)
  const unavailable=vi.fn()
  await act(async()=>root.render(createElement(ConversationView,{sessionId:'1',onUnavailable:unavailable})))
  expect(container.querySelector('select')!.value).toBe('')
  expect(unavailable).toHaveBeenCalledTimes(1)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(container.querySelectorAll('article')).toHaveLength(0)
})
it('discards a stale response after switching terminal sessions',async()=>{
  let firstResolve:(v:unknown)=>void=()=>{}
  const first=new Promise(resolve=>{firstResolve=resolve})
  const page=(text:string)=>({ok:true,json:async()=>({available:true,source:text,provider:'codex',entries:[{id:'1:0',kind:'message',role:'assistant',text}],choices:[],before:null,end:10})})
  vi.stubGlobal('fetch',vi.fn().mockReturnValueOnce(first).mockResolvedValue(page('correct')))
  await act(async()=>root.render(createElement(ConversationView,{sessionId:'1'})))
  await act(async()=>root.render(createElement(ConversationView,{sessionId:'2'})))
  await act(async()=>firstResolve(page('wrong session')))
  expect(container.textContent).toContain('correct')
  expect(container.textContent).not.toContain('wrong session')
})

it('reads only what the agent appended, and starts over when the transcript changes',async()=>{
  vi.useFakeTimers()
  const answer=(body:object,status=200)=>({ok:status<400,status,json:async()=>body})
  const fetcher=vi.fn()
    .mockResolvedValueOnce(answer({available:true,source:'claude:a',provider:'claude',entries:[{id:'0:0',kind:'message',role:'user',text:'질문'}],choices:[],before:null,end:100}))
    .mockResolvedValueOnce(answer({available:true,source:'claude:a',provider:'claude',entries:[{id:'100:0',kind:'message',role:'assistant',text:'**답**'}],end:180}))
    .mockResolvedValueOnce(answer({detail:'changed'},409))
    .mockResolvedValueOnce(answer({available:true,source:'claude:b',provider:'claude',entries:[{id:'0:0',kind:'message',role:'user',text:'새 대화'}],choices:[],before:null,end:40}))
  vi.stubGlobal('fetch',fetcher)
  await act(async()=>root.render(createElement(ConversationView,{sessionId:'1'})))
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000)})
  expect(fetcher.mock.calls[1][0]).toBe('/api/conversations/1?after=100&source=claude%3Aa')
  expect(container.querySelector('.role-assistant strong')?.textContent).toBe('답')
  expect(container.querySelectorAll('article')).toHaveLength(2)
  await act(async()=>{await vi.advanceTimersByTimeAsync(2000)})
  expect(fetcher.mock.calls[3][0]).toBe('/api/conversations/1')
  expect([...container.querySelectorAll('article')].map(a=>a.textContent?.trim())).toEqual(['새 대화'])
})
it('folds the tool runs between two messages into one line, marked by how they ended',()=>{
  const items=conversationItems([
    {id:'1:0',kind:'message',role:'assistant',text:'a',timestamp:''},
    {id:'1:1',kind:'tool',tool:'t1',name:'Bash',summary:'npm test',timestamp:''},
    {id:'2:0',kind:'result',tool:'t1',error:true,timestamp:''},
    {id:'3:0',kind:'tool',tool:'t2',name:'Read',summary:'/a.py',timestamp:''},
    {id:'4:0',kind:'message',role:'assistant',text:'b',timestamp:''},
    {id:'5:0',kind:'tool',tool:'t3',name:'Edit',summary:'/a.py',timestamp:''},
  ])
  expect(items.map(i=>i.kind==='tools'?i.runs.map(r=>`${r.name}:${r.result?r.result.error?'failed':'ok':'running'}`):i.entry.text)).toEqual(['a',['Bash:failed','Read:running'],'b',['Edit:running']])
})
