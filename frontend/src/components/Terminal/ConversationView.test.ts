import {act,createElement} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {ConversationView,conversationHtml,conversationItems,toolCounts} from './ConversationView'
import {OpenNamed,onFolder} from '../Viewer/openFile'
import {useStore} from '../../store'
import {forgetPages,keepPage,keptPage,latestPart,readPageAhead} from './conversationPages'
import {forgetFiles} from './fileNames'
import {screenListeners} from '../../ws'
import {noteMessage} from './agentRequests'

let container:HTMLDivElement,root:Root
beforeEach(()=>{
  forgetPages();forgetFiles()
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true
  container=document.createElement('div');document.body.append(container);root=createRoot(container)
  vi.stubGlobal('ResizeObserver',class {observe(){} unobserve(){} disconnect(){}})
})
afterEach(()=>{act(()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers()})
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
it('shows a conversation read before at once, and fetches only what was added since',async()=>{
  vi.useFakeTimers()
  const said=(id:number,text:string)=>({id:`${id}:0`,kind:'message',role:'assistant',text,timestamp:''})
  const answers=[{available:true,source:'claude:a',entries:[said(0,'첫 답')],choices:[],before:null,end:100},{available:true,source:'claude:a',entries:[said(100,'새 답')],end:180}]
  let send:(v:unknown)=>void=()=>{}
  const fetcher=vi.fn((_url:string)=>new Promise(resolve=>{send=()=>resolve({ok:true,status:200,json:async()=>answers.shift()})}))
  vi.stubGlobal('fetch',fetcher)
  const show=(id:string)=>act(async()=>root.render(createElement(ConversationView,{key:id,sessionId:id})))
  // Asked for as the pointer came to it: turning to it waits for that one answer, not for another.
  void readPageAhead('1')
  await show('1')
  expect([container.textContent,fetcher.mock.calls.length]).toEqual([expect.stringContaining('불러오는 중'),1])
  await act(async()=>{send(0);await vi.advanceTimersByTimeAsync(0)})
  expect([container.textContent,fetcher.mock.calls.length]).toEqual([expect.stringContaining('첫 답'),1])
  await act(async()=>root.render(createElement('p')))
  await show('1')
  expect(container.textContent).toContain('첫 답')
  expect(fetcher.mock.calls.map(call=>call[0])).toEqual(['/api/conversations/1','/api/conversations/1?after=100&source=claude%3Aa'])
  await act(async()=>{send(0);await vi.advanceTimersByTimeAsync(0)})
  expect([...container.querySelectorAll('article')].map(a=>a.textContent?.trim())).toEqual(['첫 답','새 답'])
  expect(keptPage('1')!.end).toBe(180)
  // The agent's screen moves: read again within a second, not at the next poll.
  answers.push({available:true,source:'claude:a',entries:[],end:180})
  await act(async()=>{await vi.advanceTimersByTimeAsync(900);screenListeners.get('1')!.forEach(hear=>hear({data:'',snapshot:false}));await vi.advanceTimersByTimeAsync(200)})
  expect(fetcher).toHaveBeenCalledTimes(3)
})
it('keeps the latest part of a long conversation, cut between two records',()=>{
  const entries=Array.from({length:450},(_,i)=>({id:`${Math.floor(i/3)*10}:${i%3}`,kind:'message' as const,timestamp:''}))
  const page={available:true,entries,choices:[],before:null,end:9}
  const kept=latestPart(page)
  expect([kept.entries[0].id,kept.before,kept.entries.length]).toEqual(['840:0',840,198])
  expect(latestPart({...page,entries:entries.slice(0,40)}).entries).toHaveLength(40)
  keepPage('9',{...page,available:false});expect(keptPage('9')).toBeUndefined()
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
it('shows what the agent says between its steps, lists the steps of the turn being read and counts earlier ones',async()=>{
  let at=0
  const add=(fields:object)=>({id:`${at++}:0`,timestamp:'',...fields})
  const run=(name:string,summary:string,error=false)=>{const tool=`t${at}`;return [add({kind:'tool',tool,name,summary}),add({kind:'result',tool,error})]}
  const entries=[
    add({kind:'message',role:'user',text:'첫 요청'}),...run('Bash','ls'),...run('Read','/a.py'),...run('Bash','npm test',true),add({kind:'message',role:'assistant',text:'첫 답'}),
    add({kind:'message',role:'user',text:'둘째 요청'}),add({kind:'note',text:'`a.py`부터 봅니다.'}),...run('Read','/a.py'),...run('Edit','/b.py'),
    add({kind:'note',text:'이제 돌려 봅니다.'}),...Array.from({length:13},(_,i)=>run('Bash',`step ${i}`,i===1)).flat(),add({kind:'message',role:'assistant',text:'둘째 답'}),
    add({kind:'notice',text:'여기서 중단했습니다.'}),
  ]
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,status:200,json:async()=>({available:true,source:'claude:a',provider:'claude',entries,choices:[],before:null,end:999})})))
  await act(async()=>root.render(createElement(ConversationView,{sessionId:'1'})))
  const lines=()=>[...container.querySelector('.conversation-column')!.children].map(el=>el.matches('.conversation-tools')
    ?[...el.querySelectorAll('.conversation-tool-line')].map(line=>[...line.querySelectorAll('.conversation-tool-name,.conversation-tool-summary')].map(part=>part.textContent).filter(Boolean).join(' '))
    :el.textContent!.trim())
  const steps=Array.from({length:13},(_,i)=>`Bash step ${i}`)
  expect(lines()).toEqual(['첫 요청','도구 3개1개 실패 · Bash 2 · Read 1','첫 답',
    '둘째 요청','a.py부터 봅니다.',['Read /a.py','Edit /b.py'],'이제 돌려 봅니다.',['앞의 3개 더 보기 1개 실패',...steps.slice(3)],'둘째 답','여기서 중단했습니다.'])
  expect([...container.querySelectorAll('.conversation-message.note')].map(el=>el.querySelector('code')?.textContent||'')).toEqual(['a.py',''])
  await act(async()=>([...container.querySelectorAll('button')].find(b=>b.textContent?.startsWith('앞의'))!).click())
  expect(lines()[7]).toEqual(steps)
  expect(toolCounts([{name:'Read'},{name:'Bash'},{name:'Bash'}])).toBe('Bash 2 · Read 1')
})

describe('the files a conversation names',()=>{
  const at=(path:string,folder=false)=>({paths:[path],folder,cut:false})
  const disk:Record<string,object>={'sections/ch2.tex':at('/w/sections/ch2.tex'),'main.tex':{paths:['/w/a/main.tex','/w/b/main.tex'],folder:false,cut:true},'figures/':at('/w/figures',true),
    '/w/notes/plan.md':at('/w/notes/plan.md'),'/w/b.py':at('/w/b.py')}
  const message=(id:number,text:string)=>({id:`${id}:0`,kind:'message',role:'assistant',text,timestamp:''})
  let pages:object[],asked:{names:string[];near:string[]}[],opened:unknown[][]
  const page=(entries:object[],end:number)=>({available:true,source:'claude:a',provider:'claude',entries,choices:[],before:null,end})
  const draw=(id='1')=>act(async()=>root.render(createElement(OpenNamed.Provider,{value:(...call)=>{opened.push(call)}},createElement(ConversationView,{key:id,sessionId:id}))))
  const pass=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
  const link=(text:string)=>[...document.querySelectorAll<HTMLElement>('.file-link')].find(a=>a.textContent===text)!
  beforeEach(()=>{
    vi.useFakeTimers();asked=[];opened=[]
    useStore.setState({sessions:{'1':{id:'1',cwd:'/w'}} as never})
    vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
      if(!url.endsWith('/files'))return {ok:true,status:200,json:async()=>pages.length>1?pages.shift():pages[0]}
      const body=JSON.parse(init!.body as string);asked.push(body)
      return {ok:true,status:200,json:async()=>({files:Object.fromEntries(body.names.filter((name:string)=>disk[name]).map((name:string)=>[name,disk[name]]))})}
    }))
  })
  it('open where they are named: code, links and the file of a tool run',async()=>{
    pages=[page([message(0,'`sections/ch2.tex:12`와 `gone.tex`, [계획](file:///w/notes/plan.md#L3), [없는 것](file:///w/none.md)\n\n```py\nx = 1\n```'),
      {id:'1:0',kind:'tool',tool:'t1',name:'Edit',summary:'/w/b.py',file:'/w/b.py',timestamp:''},{id:'2:0',kind:'result',tool:'t1',timestamp:''},
      {id:'3:0',kind:'tool',tool:'t2',name:'edit_file',summary:'제목 고치기',file:'/w/b.py',timestamp:''}],100)]
    await draw()
    expect(document.querySelectorAll('.file-link')).toHaveLength(0)
    await pass(100)
    expect(asked).toEqual([{names:['sections/ch2.tex','gone.tex','/w/notes/plan.md','/w/none.md','/w/b.py'],near:['/w/b.py']}])
    expect([...document.querySelectorAll('.file-link')].map(a=>a.textContent)).toEqual(['sections/ch2.tex:12','계획','/w/b.py','b.py'])
    // Drawing the links keeps the message's markup, with the colours set into its code.
    expect(container.querySelector('pre code .hljs-number')).not.toBeNull()
    act(()=>{link('sections/ch2.tex:12').click();link('계획').click();link('/w/b.py').click()})
    act(()=>{link('b.py').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})
    expect(opened).toEqual([['1','/w/sections/ch2.tex',12],['1','/w/notes/plan.md',3],['1','/w/b.py',0],['1','/w/b.py',0]])
    // Selecting the name to copy it opens nothing.
    const range=document.createRange();range.selectNodeContents(link('계획'));window.getSelection()!.addRange(range)
    act(()=>link('계획').click())
    window.getSelection()!.removeAllRanges()
    expect(opened).toHaveLength(4)
  })
  it('are asked for again while they are not there: an agent names a file before it writes it',async()=>{
    pages=[page([message(0,'`new.md`를 쓰겠습니다.')],100),page([],100),page([message(100,'다 썼습니다: `sections/ch2.tex`')],180),page([],180)]
    await draw();await pass(100)
    expect([asked.length,container.querySelectorAll('.file-link').length]).toEqual([1,0])
    await pass(2000)
    expect(asked).toHaveLength(1)
    disk['new.md']=at('/w/new.md')
    await pass(2100);await pass(100)
    delete disk['new.md']
    expect(asked[1].names).toEqual(['new.md','sections/ch2.tex'])
    expect([...container.querySelectorAll('.file-link')].map(a=>a.textContent)).toEqual(['new.md','sections/ch2.tex'])
    await pass(6000)
    expect(asked).toHaveLength(2)
  })
  it('that share a name are chosen from a list, and a folder shows in the explorer',async()=>{
    pages=[page([message(0,'`main.tex`, `figures/`')],100)]
    await draw();await pass(100)
    const choices=()=>[...document.querySelectorAll<HTMLElement>('.file-choices .ctx-menu-item')]
    const field=document.createElement('textarea');container.append(field);field.focus()
    act(()=>link('main.tex').click())
    expect(document.activeElement).toBe(choices()[0])
    expect(choices().map(button=>button.querySelector('span:last-child')!.textContent)).toEqual(['a/main.tex','b/main.tex'])
    expect(document.querySelector('.file-choices .conversation-notice')!.textContent).toContain('가까운 2개만')
    act(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))})
    expect([choices().length,document.activeElement]).toEqual([0,field])
    field.remove()
    act(()=>link('main.tex').click())
    act(()=>choices()[1].click())
    expect([opened,choices().length]).toEqual([[['1','/w/b/main.tex',0]],0])
    const folders:string[]=[],stop=onFolder(path=>{folders.push(path);return true})
    act(()=>link('figures/').click())
    stop()
    expect([folders,opened.length]).toEqual([['/w/figures'],1])
  })
  it('bring the reader back to where they were reading, and only them',async()=>{
    pages=[page([message(0,'`sections/ch2.tex`')],100)]
    let height=1000
    vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockImplementation(()=>height)
    vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(200)
    const area=()=>container.querySelector<HTMLElement>('.conversation-scroll')!
    const read=(top:number)=>act(()=>{area().scrollTop=top;area().dispatchEvent(new Event('scroll'))})
    await draw();await pass(100)
    read(300)
    act(()=>link('sections/ch2.tex').click())
    act(()=>root.render(createElement('p')))
    pages=[page([message(100,'이어진 답')],180)]
    await draw();await pass(100)
    expect(vi.mocked(fetch).mock.calls.map(call=>call[0]).filter(url=>!String(url).endsWith('/files'))).toEqual(['/api/conversations/1','/api/conversations/1?after=100&source=claude%3Aa'])
    expect([area().scrollTop,container.querySelector('.sb-text')!.textContent,container.textContent]).toEqual([300,'새 메시지',expect.stringContaining('이어진 답')])
    // Left another way, it opens at its latest message as always.
    read(300)
    act(()=>root.render(createElement('p')))
    await draw();await pass(100)
    expect(area().scrollTop).toBe(1000)
  })
})

describe('reading while the agent goes on',()=>{
  const message=(offset:number,text:string)=>({id:`${offset}:0`,kind:'message',role:'assistant',text,timestamp:''})
  let height=1000,top=0,asked:string[],answers:Record<string,unknown>
  const area=()=>container.querySelector<HTMLElement>('.conversation-scroll')!
  const pass=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms)})
  const read=(at:number)=>act(async()=>{area().scrollTop=at;area().dispatchEvent(new Event('scroll'))})
  const texts=()=>[...container.querySelectorAll('article')].map(node=>node.textContent!.trim())
  const page=(entries:unknown[],more:object)=>({available:true,source:'claude:a',choices:[],before:null,end:900,entries,...more})
  beforeEach(async()=>{
    vi.useFakeTimers()
    height=1000;top=0;asked=[]
    answers={'':page([message(500,'가'),message(600,'나')],{before:500})}
    vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockImplementation(()=>height)
    vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(200)
    vi.spyOn(Element.prototype,'scrollTop','get').mockImplementation(()=>top)
    vi.spyOn(Element.prototype,'scrollTop','set').mockImplementation(value=>{top=Math.max(0,Math.min(value,height-200))})
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url.endsWith('/files'))return {ok:true,json:async()=>({files:{}})}
      const query=url.split('?')[1]||'',key=query.split('=')[0];asked.push(key)
      const answer=answers[key]??page([],{end:Number(/after=(\d+)/.exec(query)?.[1])})
      delete answers[key]
      return {ok:true,json:async()=>answer}
    }))
    await act(async()=>root.render(createElement(ConversationView,{sessionId:'1'})));await pass(1500)
  })
  it('glides to a new message at the end, and leaves a reader who went up even a little where they are',async()=>{
    expect(top).toBe(800)
    answers.after=page([message(900,'다')],{end:950});height=1300
    await pass(2000)
    expect([texts().pop(),top,container.querySelector('.arrived')!.textContent!.trim()]).toEqual(['다',1100,'다'])
    await read(1100);await read(1090)
    answers.after=page([message(950,'라')],{end:990});height=1500
    await pass(2500)
    expect([texts().pop(),top,container.querySelector('.sb-text')?.textContent]).toEqual(['라',1090,'새 메시지'])
  })
  it('goes to the end when the reader sends something, and looks for it right away',async()=>{
    await read(400)
    const before=asked.length
    answers.after=page([message(900,'보낸 말')],{end:950});height=1200
    await act(async()=>{noteMessage('1')});await pass(260)
    expect([asked.length-before,texts().pop()]).toEqual([1,'보낸 말'])
    await pass(500)
    expect(top).toBe(1000)
  })
  it('brings earlier messages as the reader nears the top, once the view is at rest, and keeps their place',async()=>{
    await read(500);await pass(200)
    expect(asked).not.toContain('before')
    answers.before=page([message(100,'옛말')],{before:null})
    await read(250);await pass(50);await read(200);await pass(50)
    expect([asked.filter(key=>key==='before').length,texts()[0]]).toEqual([1,'가'])
    const put=vi.spyOn(HTMLElement.prototype,'scrollHeight','get').mockImplementation(()=>texts()[0]==='옛말'?1700:1000);height=1700
    await pass(150)
    expect([texts()[0],top,container.querySelector('.conversation-previous')]).toEqual(['옛말',900,null])
    put.mockRestore()
  })
})
