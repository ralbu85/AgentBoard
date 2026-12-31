import {memo,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type SyntheticEvent} from 'react'
import {createPortal,flushSync} from 'react-dom'
import {kindOfName} from '../../fileKinds'
import {useStore} from '../../store'
import {KindMark} from '../KindMark'
import {CutName} from '../FileName'
import {WorkbenchIcon} from '../WorkbenchIcon'
import {colourCode} from '../Viewer/markdownEnhance'
import {OpenNamed,openFolder} from '../Viewer/openFile'
import {screenListeners} from '../../ws'
import {glide,gliding,halt} from '../../smoothScroll'
import {requestListeners} from './agentRequests'
import {conversationMarkdown,putMath} from './conversationMarkdown'
import {keepPage,keptPage,pageComing,type Entry,type Page} from './conversationPages'
import {fromWorkspace,linkNames,namesIn,useFiles,whereabouts,type Files,type Found} from './fileNames'

// An agent's conversation from its own transcript: paragraphs, tables and code
// as written, laid out at this device's width (the terminal only has rows the
// agent already broke at the session's width).
interface ToolRun extends Entry {result?:Entry}
interface Names {files:Files;ask:(names:string[])=>void;cwd:string}
type Detail = (run:ToolRun)=>Promise<{input:string;output:string;error:boolean;done:boolean}>
type Item = {kind:'entry';entry:Entry} | {kind:'tools';id:string;runs:ToolRun[]}

const POLL = 2000, SOON = 1000   // ms between reads; while its screen moves
const RECENT = 10
const AHEAD = 1.5   // screens from the top at which earlier messages are asked for
const QUIET = 120   // ms without scrolling before they are put in: placing them would stop a moving view
// Where the reader was in a conversation they left by opening a file it names, for when they come back.
const left = new Map<string,{page:Page;top:number}>()
const PROVIDERS: Record<string, string> = {claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity'}
const order=(id:string)=>{const [offset,index]=id.split(':').map(Number);return offset*1000+(index||0)}

export function conversationHtml(text:string){
  const {html,math}=conversationMarkdown(text)
  const template=document.createElement('template');template.innerHTML=html
  // Conversation logs may contain arbitrary remote Markdown. Reading a log
  // must not make tracking requests or open local/file/javascript resources.
  template.content.querySelectorAll('img,video,audio,iframe,source,svg,style,link,meta,object,embed').forEach(node=>node.replaceWith(document.createTextNode(node.getAttribute('alt')||'')))
  template.content.querySelectorAll('*').forEach(node=>{
    for(const attribute of ['style','src','srcset','poster','background','action','formaction','ping','xlink:href'])node.removeAttribute(attribute)
    if(node.tagName!=='A')node.removeAttribute('href')
  })
  template.content.querySelectorAll('a').forEach(anchor=>{
    try{
      const url=new URL(anchor.getAttribute('href')||'')
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error()
      anchor.href=url.href;anchor.target='_blank';anchor.rel='noopener noreferrer';anchor.referrerPolicy='no-referrer'
    }catch{anchor.removeAttribute('href')}
  })
  // A wide table scrolls inside itself instead of squeezing every column.
  template.content.querySelectorAll('table').forEach(table=>{const wrap=document.createElement('div');wrap.className='conversation-table';table.replaceWith(wrap);wrap.append(table)})
  // Math last: KaTeX's own styles and SVG are what lays it out.
  putMath(template.content,math)
  return template.innerHTML
}

// Messages drawn before: turning back to a conversation parses none of it again.
const drawn=new Map<string,string>()
function messageHtml(text:string){
  const html=drawn.get(text)??conversationHtml(text)
  drawn.delete(text);drawn.set(text,html)
  if(drawn.size>600)drawn.delete(drawn.keys().next().value!)
  return html
}

const MessageBody=memo(function MessageBody({text,files,ask,cwd}:{text:string}&Names){
  const html=useMemo(()=>messageHtml(text),[text])
  const body=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(body.current){colourCode(body.current);ask(namesIn(body.current))}},[html,ask])
  useEffect(()=>{if(body.current)linkNames(body.current,files,cwd)},[html,files,cwd])
  return <div ref={body} className="conversation-message-body" dangerouslySetInnerHTML={{__html:html}} />
})

/** Tool runs between two messages fold into one line; results mark how each ended. */
export function conversationItems(entries:Entry[]):Item[]{
  const results=new Map(entries.filter(e=>e.kind==='result'&&e.tool).map(e=>[e.tool!,e]))
  const items:Item[]=[]
  for(const entry of entries){
    if(entry.kind==='result')continue
    if(entry.kind==='tool'){
      const last=items[items.length-1],run={...entry,result:results.get(entry.tool||'')}
      if(last?.kind==='tools')last.runs.push(run)
      else items.push({kind:'tools',id:entry.id,runs:[run]})
      continue
    }
    items.push({kind:'entry',entry})
  }
  return items
}

/** Where the latest request stands: the tool runs after it are the turn being read. */
export const latestRequest=(items:Item[])=>items.reduce((at,item,i)=>item.kind==='entry'&&(item.entry.kind==='command'||item.entry.role==='user')?i:at,-1)

/** What a folded line holds, by tool: "Bash 14 · Read 5 · Edit 3". */
export function toolCounts(runs:{name?:string}[]):string{
  const counts=new Map<string,number>()
  for(const run of runs)counts.set(run.name||'',(counts.get(run.name||'')||0)+1)
  return [...counts].sort((a,b)=>b[1]-a[1]).map(([name,count])=>`${name} ${count}`).join(' · ')
}

const mark=(run:ToolRun)=>!run.result?'…':<WorkbenchIcon name={run.result.error?'close':'check'}/>

function ToolLine({run,detail,names:{files,ask,cwd}}:{run:ToolRun;detail:Detail;names:Names}){
  const [open,setOpen]=useState(false),[data,setData]=useState<{input:string;output:string;error:boolean;done:boolean}>(),[error,setError]=useState('')
  const toggle=async()=>{
    setOpen(!open)
    if(open||data)return
    try{setData(await detail(run))}catch(e){setError(e instanceof Error?e.message:'불러오지 못했습니다.')}
  }
  const file=run.file||'',found=file?files[file]:undefined,ended=!!run.result
  useEffect(()=>{if(file)ask([file])},[file,ended,ask])   // again when it ends: a file it writes may be new
  // Without words of the agent's own the line is the file's place, and the place itself is the link.
  const place=run.summary||'',itself=!!found&&!!place&&file.endsWith(place.replace(/^…/,''))
  return <li className={`conversation-tool ${run.result?.error?'failed':run.result?'':'running'}`}>
    <div className="conversation-tool-row">
      <button className="conversation-tool-line" aria-expanded={open} onClick={()=>void toggle()}>
        <span className="conversation-tool-mark" aria-label={!run.result?'실행 중':run.result.error?'실패':'완료'}>{mark(run)}</span>
        <span className="conversation-tool-name">{run.name}</span>
        {!itself&&<span className="conversation-tool-summary">{place}</span>}
      </button>
      {found&&<a className="file-link" role="link" tabIndex={0} data-file={file} data-tip={`${file.replace(/\/+$/,'').split('/').pop()}\n${whereabouts(found,0,cwd)}`}><CutName name={itself?place:file.replace(/\/+$/,'').split('/').pop()||file}/></a>}
    </div>
    {open&&<div className="conversation-tool-detail">
      {error?<p className="conversation-notice">{error}</p>:!data?<p className="conversation-notice">불러오는 중…</p>:<>
        {data.input&&<pre>{data.input}</pre>}
        {data.output?<pre className={data.error?'failed':''}>{data.output}</pre>:<p className="conversation-notice">{data.done?'출력 없음':'아직 결과가 없습니다.'}</p>}
      </>}
    </div>}
  </li>
}

function ToolGroup({runs,latest,detail,names}:{runs:ToolRun[];latest:boolean;detail:Detail;names:Names}){
  const [open,setOpen]=useState(false)
  const failures=(some:ToolRun[])=>some.filter(run=>run.result?.error).length
  // The turn being read shows its steps; one folded line would name none of them but the last.
  if(latest||runs.length===1){
    const first=open?0:Math.max(0,runs.length-RECENT),missed=failures(runs.slice(0,first))
    return <ul className="conversation-tools">
      {first>0&&<li><button className="conversation-tool-line" onClick={()=>setOpen(true)}>
        <span className="conversation-tool-mark"><WorkbenchIcon name="chevron-up"/></span>
        <span className="conversation-tool-name">앞의 {first}개 더 보기</span>
        <span className="conversation-tool-summary">{missed?`${missed}개 실패`:''}</span>
      </button></li>}
      {runs.slice(first).map(run=><ToolLine key={run.id} run={run} detail={detail} names={names}/>)}
    </ul>
  }
  const failed=failures(runs),running=runs.some(run=>!run.result)
  return <div className={`conversation-tool-group${failed?' failed':''}${running?' running':''}`}>
    <button className="conversation-tool-line" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <span className="conversation-tool-mark">{running?'…':<WorkbenchIcon name={failed?'close':'check'}/>}</span>
      <span className="conversation-tool-name">도구 {runs.length}개</span>
      <span className="conversation-tool-summary">{failed?`${failed}개 실패 · `:''}{toolCounts(runs)}</span>
    </button>
    {open&&<ul className="conversation-tools">{runs.map(run=><ToolLine key={run.id} run={run} detail={detail} names={names}/>)}</ul>}
  </div>
}

interface Choosing {found:Found;line:number;left:number;top:number;bottom:number}

/** A name several files share: which of them to open. */
function FileChoices({of:{found,left,top,bottom},cwd,onPick,onClose}:{of:Choosing;cwd:string;onPick:(path:string)=>void;onClose:()=>void}){
  const list=useRef<HTMLDivElement>(null),close=useRef(onClose);close.current=onClose
  const [at,setAt]=useState({left,top:bottom+4})
  useLayoutEffect(()=>{
    const {width,height}=list.current!.getBoundingClientRect(),before=document.activeElement as HTMLElement|null
    setAt({left:Math.max(8,Math.min(left,window.innerWidth-width-8)),top:bottom+4+height>window.innerHeight-8?Math.max(8,top-height-4):bottom+4})
    list.current!.querySelector('button')?.focus()
    const outside=(event:PointerEvent)=>{if(!list.current?.contains(event.target as Node))close.current()}
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close.current();before?.focus({preventScroll:true})}}
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true)
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true)}
  },[])
  return createPortal(<div ref={list} className="ctx-menu file-choices" role="menu" aria-label="열 파일 고르기" style={at}>
    {found.paths.map(path=><button key={path} className="ctx-menu-item" role="menuitem" onClick={()=>onPick(path)}>
      {found.folder?<WorkbenchIcon name="folder"/>:<KindMark kind={kindOfName(path)}/>}<span>{fromWorkspace(path,cwd)}</span>
    </button>)}
    {found.cut&&<p className="conversation-notice">가까운 {found.paths.length}개만 보여 줍니다. 다른 것은 파일 탐색기에서 찾아 주세요.</p>}
  </div>,document.body)
}

export function ConversationView({sessionId,onUnavailable}:{sessionId:string;onUnavailable?:()=>void}){
  const [page,setPage]=useState<Page|undefined>(()=>left.get(sessionId)?.page||keptPage(sessionId)),[error,setError]=useState(''),[loading,setLoading]=useState(true)
  const [pick,setPick]=useState(false),[revision,setRevision]=useState(0),[newer,setNewer]=useState(false),[away,setAway]=useState(false)
  const area=useRef<HTMLDivElement>(null),current=useRef<Page|undefined>(undefined),busy=useRef(false),alive=useRef(0)
  // A session opens at its latest message and stays there until the reader scrolls up.
  const follow=useRef(true)
  const seen=useRef(0),opened=useRef(0),arrived=useRef(new Set<string>())
  const waiting=useRef<Page|undefined>(undefined),resting=useRef(0),refused=useRef(false)
  const unavailable=useRef(onUnavailable);unavailable.current=onUnavailable
  const cwd=useStore(s=>s.sessions[sessionId]?.cwd||''),openNamed=useContext(OpenNamed)
  const {files,ask}=useFiles(sessionId,()=>(current.current?.entries||[]).flatMap(entry=>entry.file?[entry.file]:[]))
  const names=useMemo(()=>({files,ask,cwd}),[files,ask,cwd]),[choosing,setChoosing]=useState<Choosing>()
  const leaving=useRef({top:0,at:0})
  const show=(path:string,folder:boolean,line:number)=>{
    setChoosing(undefined)
    if(folder){openFolder(path);return}
    leaving.current={top:area.current?.scrollTop||0,at:Date.now()}
    openNamed(sessionId,path,line)
  }
  const openLink=(event:SyntheticEvent)=>{
    const link=(event.target as Element).closest<HTMLElement>('.file-link'),found=link&&files[link.dataset.file||'']
    if(!link||!found||event.type==='click'&&window.getSelection()?.isCollapsed===false)return
    event.preventDefault()
    const line=Number(link.dataset.line)||0,{left,top,bottom}=link.getBoundingClientRect()
    if(found.paths.length>1)setChoosing({found,line,left,top,bottom})
    else show(found.paths[0],found.folder,line)
  }
  // To the end: at once while the page is being opened, else gliding there.
  const toEnd=()=>{
    const el=area.current
    if(!el)return
    if(Date.now()-opened.current<1000){halt(el);el.scrollTop=el.scrollHeight;seen.current=el.scrollTop}
    else if(!gliding(el))glide(el,()=>el.scrollHeight-el.clientHeight)
  }
  // Any way up is reading, however short: new text then leaves the view alone. The end itself, or on the way down close to it, follows again.
  const scrolled=()=>{
    const el=area.current!,top=el.scrollTop,gap=el.scrollHeight-el.clientHeight-top
    if(top<seen.current&&gap>2)follow.current=false
    else if(gap<24&&!gliding(el))follow.current=true
    seen.current=top
    setAway(gap>=24&&!follow.current)
    if(gap<24)setNewer(false)
    earlier()
  }
  const selecting=()=>{const selection=window.getSelection();return !!(selection&&!selection.isCollapsed&&area.current?.contains(selection.anchorNode))}
  // A kept page is at its place before it is first seen.
  useLayoutEffect(()=>{const el=area.current;if(el&&page)seen.current=el.scrollTop=left.get(sessionId)?.top??el.scrollHeight},[])
  const url=(query='')=>`/api/conversations/${encodeURIComponent(sessionId)}${query}`
  const apply=(next:Page,how:'replace'|'older'|'newer')=>{
    const el=area.current,stick=how==='replace'||how==='newer'&&follow.current&&!selecting(),oldHeight=el?.scrollHeight||0,oldTop=el?.scrollTop||0
    if(how==='older')follow.current=false
    const existing=current.current
    if(existing&&how!=='replace'){
      const merged=new Map([...existing.entries,...next.entries].map(e=>[e.id,e]))
      next={...existing,...next,entries:[...merged.values()].sort((a,b)=>order(a.id)-order(b.id)),
        before:how==='older'?next.before:existing.before,end:how==='newer'?next.end:existing.end}
    }
    if(how==='newer')for(const entry of next.entries)if(!existing?.entries.some(e=>e.id===entry.id))arrived.current.add(entry.id)
    if(how==='replace'){arrived.current.clear();waiting.current=undefined;opened.current=Date.now()}
    // Drawn now, so the view is put in its place before anyone sees it out of it.
    current.current=next;flushSync(()=>{setPage(next);setError('')});keepPage(sessionId,next)
    if(how==='newer'&&next.entries.length!==existing?.entries.length&&!stick)setNewer(true)
    if(!el||el!==area.current)return
    if(how==='older'){halt(el);el.scrollTop=seen.current=oldTop+el.scrollHeight-oldHeight}
    else if(stick)toEnd()
  }
  useEffect(()=>{
    const generation=++alive.current,controller=new AbortController()
    // Back from a file this conversation named: at the place it was left, which reads on from there.
    const back=left.get(sessionId);left.delete(sessionId)
    // Any other time: as it was last read here, at its end, and what was added since follows.
    const kept=back?.page||keptPage(sessionId)
    current.current=kept;setPage(kept);setLoading(!kept);setError('');setNewer(false);setAway(!!back);busy.current=false;follow.current=!back
    opened.current=Date.now();waiting.current=undefined;refused.current=false;arrived.current.clear()
    if(back)requestAnimationFrame(()=>{if(area.current)seen.current=area.current.scrollTop=back.top})
    const get=async(query:string)=>{
      const response=await fetch(url(query),{credentials:'include',signal:controller.signal,cache:'no-store'})
      const data=await response.json()
      return {response,data}
    }
    let checked=0,began=0,soon=0
    const read=async()=>{
      if(busy.current)return
      began=Date.now()
      const known=current.current
      // Without a transcript the server searches the workspace's transcripts; look again only now and then.
      if(known&&!known.available&&Date.now()-checked<15000)return
      busy.current=true
      checked=Date.now()
      try{
        // After the first page, only what the agent appended since is read.
        if(known?.available&&known.end!=null){
          const {response,data}=await get(`?after=${known.end}&source=${encodeURIComponent(known.source||'')}`)
          if(alive.current!==generation)return
          if(response.status===409||data.reset){current.current=undefined;busy.current=false;await read();return}
          if(!response.ok)throw Error(data.detail||'대화를 불러오지 못했습니다.')
          if(data.entries.length||data.end!==known.end)apply(data,'newer')
          return
        }
        // Asked for when the pointer came to the session: it is on its way, or here by now.
        const coming=known?undefined:pageComing(sessionId)
        if(coming){
          await coming
          if(alive.current!==generation)return
          const page=keptPage(sessionId)
          if(page){apply(page,'replace');return}
        }
        const {response,data}=await get('')
        if(!response.ok)throw Error(data.detail||'대화를 불러오지 못했습니다.')
        if(alive.current!==generation)return
        apply(data,'replace')
        if(!data.available)unavailable.current?.()
      }catch(e){if(!controller.signal.aborted&&alive.current===generation)setError(e instanceof Error?e.message:'연결 실패')}
      finally{if(alive.current===generation){setLoading(false);busy.current=false}}
    }
    void read()
    const timer=setInterval(()=>{if(!document.hidden)void read()},POLL)
    const shown=()=>{if(!document.hidden)void read()}
    document.addEventListener('visibilitychange',shown)
    // The agent's screen moved: what it says is in its transcript about now.
    const moved=()=>{
      if(soon||document.hidden)return
      soon=window.setTimeout(()=>{soon=0;void read()},Math.max(150,began+SOON-Date.now()))
    }
    let frames=screenListeners.get(sessionId)
    if(!frames)screenListeners.set(sessionId,frames=new Set())
    frames.add(moved)
    // The reader sent something: to the end, and what they sent is in the transcript in a moment.
    let sent:number[]=[]
    const asked=()=>{
      follow.current=true;toEnd()
      sent.forEach(clearTimeout);sent=[200,700].map(ms=>window.setTimeout(()=>void read(),ms))
    }
    let requests=requestListeners.get(sessionId)
    if(!requests)requestListeners.set(sessionId,requests=new Set())
    requests.add(asked)
    return()=>{
      requests.delete(asked);if(!requests.size&&requestListeners.get(sessionId)===requests)requestListeners.delete(sessionId)
      sent.forEach(clearTimeout);clearTimeout(resting.current)
      frames.delete(moved);if(!frames.size&&screenListeners.get(sessionId)===frames)screenListeners.delete(sessionId)
      clearTimeout(soon);controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',shown);alive.current++
      const {top,at}=leaving.current;leaving.current={top:0,at:0}
      if(Date.now()-at<5000&&!follow.current&&current.current?.available)left.set(sessionId,{page:current.current,top})
    }
  },[sessionId,revision])
  // The strip below appearing, code colours and diagrams drawn late: heights change
  // after a page is shown, so a view at the bottom is put back there.
  useEffect(()=>{
    const el=area.current
    if(!el)return
    const keep=new ResizeObserver(()=>{if(follow.current&&!selecting()&&el.scrollHeight-el.clientHeight-el.scrollTop>1)toEnd()})
    keep.observe(el)
    if(el.firstElementChild)keep.observe(el.firstElementChild)
    // The reader's own hand comes first: a glide stops where it is.
    const wheel=(event:WheelEvent)=>{if(event.ctrlKey)return;halt(el);if(event.deltaY<0&&el.scrollTop>0)follow.current=false}
    const hold=()=>halt(el)
    el.addEventListener('wheel',wheel,{passive:true})
    for(const event of ['touchstart','pointerdown'])el.addEventListener(event,hold,{passive:true})
    return()=>{keep.disconnect();halt(el);el.removeEventListener('wheel',wheel);for(const event of ['touchstart','pointerdown'])el.removeEventListener(event,hold)}
  },[])
  // Earlier messages come by themselves as the reader nears the top, and go in once the view is at rest.
  const previous=async(pressed=false)=>{
    if(page?.before==null||busy.current||waiting.current)return
    const generation=alive.current;busy.current=true;setLoading(true)
    try{
      const response=await fetch(url(`?before=${page.before}&source=${encodeURIComponent(page.source||'')}`),{credentials:'include',cache:'no-store'})
      const data=await response.json();if(!response.ok)throw Error(data.detail||'이전 대화를 불러오지 못했습니다.')
      if(alive.current!==generation)return
      refused.current=false
      if(pressed||!resting.current)apply(data,'older')
      else waiting.current=data
    }catch(e){if(alive.current===generation){refused.current=true;setError(e instanceof Error?e.message:'연결 실패')}}
    finally{if(alive.current===generation){busy.current=false;setLoading(false)}}
  }
  const earlier=()=>{
    const el=area.current!
    window.clearTimeout(resting.current)
    resting.current=window.setTimeout(()=>{
      resting.current=0
      const older=waiting.current;waiting.current=undefined
      if(older)apply(older,'older')
    },QUIET)
    if(!follow.current&&!refused.current&&page?.before!=null&&el.scrollTop<el.clientHeight*AHEAD)void previous()
  }
  const bind=async(source:string)=>{
    setLoading(true)
    try{
      const response=await fetch(url(),{method:'PUT',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:source||null})})
      const data=await response.json();if(!response.ok)throw Error(data.detail||'대화를 연결하지 못했습니다.')
      setPick(false);setRevision(n=>n+1)
    }catch(e){setError(e instanceof Error?e.message:'연결 실패');setLoading(false)}
  }
  const detail=async(run:ToolRun)=>{
    const response=await fetch(url(`/tool?at=${run.id.split(':')[0]}&tool=${encodeURIComponent(run.tool||'')}&source=${encodeURIComponent(current.current?.source||'')}`),{credentials:'include',cache:'no-store'})
    const data=await response.json();if(!response.ok)throw Error(data.detail||'불러오지 못했습니다.')
    return data
  }
  const items=useMemo(()=>conversationItems(page?.entries||[]),[page?.entries]),request=latestRequest(items)
  return <div className="conversation-view">
    {(error||page?.limited||pick||page&&!page.available)&&<div className="conversation-controls">
      {error&&<p role="alert" className="conversation-notice">{error}</p>}
      {page?.limited&&<p className="conversation-notice">큰 기록은 이 보기에서 생략될 수 있습니다. 터미널 또는 원본 기록을 확인해 주세요.</p>}
      {(pick||page&&!page.available)&&<div className="conversation-picker">
        <p>{page?.reason||'이 터미널에서 사용한 대화를 선택하세요.'}</p>
        <select aria-label="연결할 원본 대화" value={page?.binding==='manual'?page.source:''} disabled={loading} onChange={event=>void bind(event.target.value)}>
          <option value="">자동 연결</option>
          {page?.choices.map(choice=><option key={choice.key} value={choice.key}>{PROVIDERS[choice.provider]||choice.provider} · {choice.timestamp.slice(0,16).replace('T',' ')} · {choice.id.slice(0,8)}</option>)}
        </select>
      </div>}
    </div>}
    {loading&&!page&&<p className="conversation-notice" role="status">대화를 불러오는 중…</p>}
    <div className="conversation-scroll" ref={area} onClick={openLink} onKeyDown={event=>{if(event.key==='Enter')openLink(event)}} onScroll={scrolled}><div className="conversation-column">
      {page?.before!=null&&<button className="btn conversation-previous" disabled={loading} onClick={()=>void previous(true)}>{loading?'이전 대화를 불러오는 중…':'이전 대화 불러오기'}</button>}
      {page?.available&&!items.length&&<p className="conversation-notice">아직 표시할 메시지가 없습니다.</p>}
      {items.map((item,i)=>item.kind==='tools'
        ?<ToolGroup key={item.id} runs={item.runs} latest={i>request} detail={detail} names={names}/>
        :item.entry.kind==='message'?<article key={item.entry.id} className={`conversation-message role-${item.entry.role}${arrived.current.has(item.entry.id)?' arrived':''}`}><MessageBody text={item.entry.text||''} {...names}/></article>
        :item.entry.kind==='note'?<article key={item.entry.id} className={`conversation-message note${arrived.current.has(item.entry.id)?' arrived':''}`}><MessageBody text={item.entry.text||''} {...names}/></article>
        :item.entry.kind==='command'?<p key={item.entry.id} className="conversation-command"><code>{item.entry.text}</code></p>
        :item.entry.kind==='output'?<pre key={item.entry.id} className="conversation-output">{item.entry.text}</pre>
        :item.entry.kind==='compact'?<p key={item.entry.id} className="conversation-divider">이전 대화를 요약했습니다</p>
        :<p key={item.entry.id} className="conversation-notice">{item.entry.text}</p>)}
    </div></div>
    {choosing&&<FileChoices of={choosing} cwd={cwd} onPick={path=>show(path,choosing.found.folder,choosing.line)} onClose={()=>setChoosing(undefined)}/>}
    {/* A conversation found automatically can't be swapped by hand, and its line
        only took a row from the text; a chosen one says so and can be swapped. */}
    {page?.available&&page.binding==='manual'&&<div className="conversation-footer">
      <span>{PROVIDERS[page.provider||'']||page.provider} · 직접 고른 대화</span>
      <button className="btn btn-xs" onClick={()=>setPick(v=>!v)}>다른 대화 고르기</button>
    </div>}
    {(away||newer)&&<button className="scroll-bottom-btn" aria-label="맨 아래로" title="맨 아래로"
      onClick={()=>{follow.current=true;opened.current=0;toEnd();setNewer(false);setAway(false)}}>
      <WorkbenchIcon name="arrow-down"/><span className="sb-text">{newer?'새 메시지':'맨 아래'}</span>
    </button>}
  </div>
}
