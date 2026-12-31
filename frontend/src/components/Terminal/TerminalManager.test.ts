/**
 * Tests the REAL TerminalManager against @xterm/headless (aliased in
 * vitest.config.ts) — the scroll-deferral state machine, LRU eviction, and
 * page-view routing run on the actual xterm core buffer, no browser needed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../../store'
import * as TM from './TerminalManager'

const made: string[] = []

function makeOpened(id: string) {
  made.push(id)
  const inst = TM.create(id)
  // Tests don't mount into a real DOM — mark writable directly.
  inst.opened = true
  return inst
}

const flush = (inst: ReturnType<typeof TM.create>) =>
  new Promise<void>((res) => inst.term.write('', () => res()))

const lines = (tag: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${tag}-${i + 1}`).join('\r\n')

function bufText(inst: ReturnType<typeof TM.create>): string {
  const b = inst.term.buffer.active
  const out: string[] = []
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '')
  return out.join('\n')
}

const viewportY = (inst: ReturnType<typeof TM.create>) => inst.term.buffer.active.viewportY
const atBottom = (inst: ReturnType<typeof TM.create>) =>
  inst.term.buffer.active.viewportY === inst.term.buffer.active.baseY

afterEach(() => {
  for (const id of made.splice(0)) TM.destroy(id)
  useStore.setState({ activeId: null, sessions: {} } as never)
})

describe('snapshot application', () => {
  it('applies at bottom and pins the viewport to the bottom', async () => {
    const inst = makeOpened('s1')
    TM.writeSnapshot('s1', lines('first', 100))
    await flush(inst)
    expect(bufText(inst)).toContain('first-100')
    expect(atBottom(inst)).toBe(true)
  })

  it('defers while scrolled up: content and scroll position stay put', async () => {
    const inst = makeOpened('s2')
    TM.writeSnapshot('s2', lines('old', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    const vp = viewportY(inst)
    expect(TM.isScrolledUp('s2')).toBe(true)

    TM.writeSnapshot('s2', lines('new', 100))
    await flush(inst)
    expect(bufText(inst)).toContain('old-100')   // buffer untouched
    expect(bufText(inst)).not.toContain('new-100')
    expect(viewportY(inst)).toBe(vp)             // reader not yanked
  })

  it('holds only the LATEST deferred snapshot', async () => {
    const inst = makeOpened('s3')
    TM.writeSnapshot('s3', lines('base', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    TM.writeSnapshot('s3', lines('mid', 50))
    TM.writeSnapshot('s3', lines('last', 50))
    TM.scrollToBottom('s3')
    await flush(inst)
    expect(bufText(inst)).toContain('last-50')
    expect(bufText(inst)).not.toContain('mid-50')
  })
})

describe('returning to the bottom', () => {
  it('TM.scrollToBottom applies the deferred snapshot and pins bottom', async () => {
    const inst = makeOpened('r1')
    TM.writeSnapshot('r1', lines('old', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    TM.writeSnapshot('r1', lines('new', 100))

    TM.scrollToBottom('r1')
    await flush(inst)
    expect(bufText(inst)).toContain('new-100')
    expect(bufText(inst)).not.toContain('old-100') // \x1b[3J rebuilt the buffer
    expect(atBottom(inst)).toBe(true)
  })

  it('flushDeferred is a no-op while scrolled up, applies once back at bottom', async () => {
    const inst = makeOpened('r2')
    TM.writeSnapshot('r2', lines('old', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    TM.writeSnapshot('r2', lines('new', 100))

    TM.flushDeferred('r2')                       // still scrolled up → no-op
    await flush(inst)
    expect(bufText(inst)).not.toContain('new-100')

    inst.term.scrollToBottom()                   // user scrolls down manually
    TM.flushDeferred('r2')                       // TerminalPane's 300ms poll path
    await flush(inst)
    expect(bufText(inst)).toContain('new-100')
  })

  it('writeScreen at bottom flushes the deferred snapshot first', async () => {
    const inst = makeOpened('r3')
    TM.writeSnapshot('r3', lines('old', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    TM.writeSnapshot('r3', lines('grown', 100))

    inst.term.scrollToBottom()
    TM.writeScreen('r3', 'FRESH-FRAME')
    await flush(inst)
    const text = bufText(inst)
    // Scrollback from the deferred snapshot is restored (rows that were above
    // the visible area)…
    expect(text).toContain('grown-60')
    // …while the visible area belongs to the live frame — the snapshot's
    // bottom rows are intentionally overwritten by the fresher screen state.
    expect(text).toContain('FRESH-FRAME')
    expect(text).not.toContain('old-100')
  })
})

describe('writeScreen while scrolled up', () => {
  it('updates the screen rows without moving the viewport or flushing', async () => {
    const inst = makeOpened('w1')
    TM.writeSnapshot('w1', lines('old', 100))
    await flush(inst)
    inst.term.scrollLines(-10)
    const vp = viewportY(inst)
    TM.writeSnapshot('w1', lines('deferred', 100))

    TM.writeScreen('w1', 'LIVE-FRAME')
    await flush(inst)
    expect(bufText(inst)).toContain('LIVE-FRAME')      // screen area updated
    expect(bufText(inst)).not.toContain('deferred-100') // still held back
    expect(viewportY(inst)).toBe(vp)                    // reader undisturbed
  })
})

describe('LRU eviction', () => {
  it('caps live instances and never evicts the active session', () => {
    useStore.setState({ activeId: 'e-0' } as never)
    for (let i = 0; i < 14; i++) makeOpened(`e-${i}`)
    const live = TM._liveIds().filter((id) => id.startsWith('e-'))
    expect(live.length).toBeLessThanOrEqual(12)  // MAX_LIVE_TERMINALS (desktop)
    expect(live).toContain('e-0')                // active survives
    expect(live).not.toContain('e-1')            // oldest non-active evicted
  })
})

describe('pageView routing', () => {
  it('scrolls the local scrollback for normal sessions', async () => {
    useStore.setState({ sessions: { p1: { altScreen: false } } } as never)
    const inst = makeOpened('p1')
    TM.writeSnapshot('p1', lines('pg', 200))
    await flush(inst)
    const before = viewportY(inst)
    expect(TM.pageView('p1', true)).toBe(true)   // handled locally
    expect(viewportY(inst)).toBeLessThan(before)
  })

  it('declines for alt-screen sessions so the caller forwards the key', () => {
    useStore.setState({ sessions: { p2: { altScreen: true } } } as never)
    makeOpened('p2')
    expect(TM.pageView('p2', true)).toBe(false)
  })
})


describe('independent desktop height',()=>{
  function display(id:string,height:number){
    const inst=makeOpened(id)
    const container=document.createElement('div')
    Object.defineProperty(container,'clientWidth',{value:800,configurable:true})
    Object.defineProperty(container,'clientHeight',{value:height,configurable:true})
    ;(inst.term as any)._core._renderService={dimensions:{css:{cell:{width:8,height:15}}}}
    container.append(inst.el)
    return {inst,container}
  }
  it('fills taller views with history and updates only the bottom source screen',async()=>{
    const {inst,container}=display('height-history',900)
    TM.writeSnapshot(inst.id,lines('old',140),80,40,true)
    await flush(inst)
    expect(inst.term.rows).toBe(60)
    expect(inst.term.cols).toBe(80)
    const view=()=>inst.term.buffer.active.getLine(inst.term.buffer.active.viewportY)?.translateToString(true)
    expect(view()).toBe('old-81')
    TM.writeScreen(inst.id,lines('live',40),80,40,true)
    await flush(inst)
    expect(view()).toBe('old-81')
    expect(bufText(inst)).toContain('old-100')
    expect(bufText(inst)).not.toContain('old-101')
    expect(bufText(inst)).toContain('live-40')
    Object.defineProperty(container,'clientHeight',{value:630,configurable:true})
    TM.refit(inst.id);await flush(inst)
    expect(inst.term.rows).toBe(42)
    expect(view()).toBe('old-99')
    Object.defineProperty(container,'clientHeight',{value:1050,configurable:true})
    TM.refit(inst.id);await flush(inst)
    expect(inst.term.rows).toBe(70)
    expect(view()).toBe('old-71')
    expect(bufText(inst).match(/live-40/g)).toHaveLength(1)
  })
  it('preserves empty source rows, cursor coordinates, and the reader position',async()=>{
    const {inst,container}=display('height-cursor',900)
    const screen='first\r\nsecond\r\nprompt'+ '\r\n'.repeat(37)+'\r\x1b[37A\x1b[6C'
    TM.writeSnapshot(inst.id,lines('history',80)+'\r\n'+screen,80,40,true)
    await flush(inst)
    expect(inst.term.buffer.active.cursorY).toBe(22)
    expect(inst.term.buffer.active.cursorX).toBe(6)
    TM.writeScreen(inst.id,screen.replace('prompt','answer'),80,40,true)
    await flush(inst)
    expect(inst.term.buffer.active.cursorY).toBe(22)
    inst.term.scrollLines(-20)
    const position=viewportY(inst)
    Object.defineProperty(container,'clientHeight',{value:750,configurable:true})
    TM.refit(inst.id);await flush(inst)
    expect(viewportY(inst)).toBe(position)
    expect(bufText(inst)).toContain('answer')
  })
  it('keeps the source height for older servers without full-row frames',async()=>{
    const {inst}=display('height-legacy',900)
    TM.writeSnapshot(inst.id,lines('legacy',100),80,40)
    await flush(inst)
    expect(inst.term.rows).toBe(40)
  })
  it('preserves the logical scroll position when CSS zoom changes native offsets',async()=>{
    const {inst,container}=display('zoom-scroll',900)
    TM.writeSnapshot(inst.id,lines('history',100),80,40)
    await flush(inst)
    const frames:FrameRequestCallback[]=[]
    vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.push(cb);return frames.length})
    try{
      // Within 10% of the session's 640px: scaled (a narrower pane re-wraps instead).
      Object.defineProperty(container,'clientWidth',{value:600,configurable:true})
      TM.refit(inst.id)
      inst.term.scrollLines(-10) // native scroll adjustment during zoom layout
      frames.shift()!(0)
      expect(atBottom(inst)).toBe(true)
      inst.term.scrollLines(-20)
      const position=viewportY(inst)
      Object.defineProperty(container,'clientWidth',{value:580,configurable:true})
      TM.refit(inst.id)
      inst.term.scrollToBottom()
      frames.shift()!(0)
      expect(viewportY(inst)).toBe(position)
    }finally{vi.unstubAllGlobals()}
  })
})


describe('dynamic source width',()=>{
  it('replaces old-width history and rejects frames from an older grid revision',async()=>{
    const inst=makeOpened('dynamic-source')
    TM.writeSnapshot(inst.id,lines('old',100),80,40,true,10,true)
    await flush(inst)
    inst.term.scrollLines(-10)
    TM.writeSnapshot(inst.id,lines('new',100),160,40,true,11,true)
    await flush(inst)
    expect(inst.term.cols).toBe(160)
    expect(bufText(inst)).toContain('new-100')
    expect(bufText(inst)).not.toContain('old-100')
    TM.writeScreen(inst.id,lines('stale',40),80,40,true,10,true)
    await flush(inst)
    expect(inst.term.cols).toBe(160)
    expect(bufText(inst)).not.toContain('stale-40')
  })
  it('waits for a snapshot if a new-size live frame arrives before its snapshot',async()=>{
    const inst=makeOpened('dynamic-first-screen')
    TM.writeSnapshot(inst.id,lines('base',100),80,40,true,20,true)
    await flush(inst)
    TM.writeScreen(inst.id,lines('early',40),140,40,true,21,true)
    await flush(inst)
    expect(bufText(inst)).not.toContain('early-40')
    TM.writeSnapshot(inst.id,lines('replacement',100),140,40,true,21,true)
    await flush(inst)
    TM.writeScreen(inst.id,lines('current',40),140,40,true,21,true)
    await flush(inst)
    expect(bufText(inst)).toContain('replacement-60')
    expect(bufText(inst)).toContain('current-40')
  })
})

describe('session navigation',()=>{
  it('reveals the last source rows in a short desktop split pane as well as xterm history',async()=>{
    const inst=makeOpened('short-return'),container=document.createElement('div')
    Object.defineProperty(inst.el,'clientHeight',{value:300})
    Object.defineProperty(inst.el,'scrollHeight',{value:600})
    TM.mountInto(inst.id,container)
    TM.writeSnapshot(inst.id,lines('latest',150));await flush(inst)
    expect(atBottom(inst)).toBe(true)
    expect(TM.isScrolledUp(inst.id)).toBe(false)
    inst.el.scrollTop=0
    expect(TM.isScrolledUp(inst.id)).toBe(true)
    TM.writeSnapshot(inst.id,lines('new',180));await flush(inst)
    expect(bufText(inst)).not.toContain('new-180')
    TM.scrollToBottom(inst.id);await flush(inst)
    expect(bufText(inst)).toContain('new-180')
    expect(TM.isScrolledUp(inst.id)).toBe(false)
  })

  it('goes on with new output when a taller input box takes rows of a short pane',async()=>{
    const inst=makeOpened('short-shrink'),container=document.createElement('div')
    let height=300,top=0
    Object.defineProperty(inst.el,'clientHeight',{get:()=>height});Object.defineProperty(inst.el,'scrollHeight',{value:600})
    Object.defineProperty(inst.el,'scrollTop',{get:()=>top,set(value:number){top=Math.max(0,Math.min(value,600-height))}})
    TM.mountInto(inst.id,container)
    TM.writeSnapshot(inst.id,lines('latest',150));await flush(inst)
    height=200
    TM.writeSnapshot(inst.id,lines('new',180));await flush(inst)
    expect(bufText(inst)).toContain('new-180')
    expect(top).toBe(400)
  })

  it('reopens a retained terminal at its latest output and catches up deferred history',async()=>{
    const inst=makeOpened('return-latest')
    const old=document.createElement('div'),next=document.createElement('div')
    old.append(inst.el)
    TM.writeSnapshot(inst.id,lines('old',100));await flush(inst)
    inst.term.scrollLines(-30)
    TM.writeSnapshot(inst.id,lines('latest',150))
    TM.unmountFrom(inst.id,old)
    expect(old.contains(inst.el)).toBe(false)
    TM.mountInto(inst.id,next);await flush(inst)
    expect(bufText(inst)).toContain('latest-150')
    expect(atBottom(inst)).toBe(true)
    TM.writeSnapshot(inst.id,lines('fresh',180));await flush(inst)
    expect(bufText(inst)).toContain('fresh-180')
    expect(atBottom(inst)).toBe(true)
  })

  it('ignores scroll restoration queued for a previous mount',async()=>{
    const inst=makeOpened('return-resize'),old=document.createElement('div'),next=document.createElement('div')
    Object.defineProperty(old,'clientWidth',{value:800})
    Object.defineProperty(old,'clientHeight',{value:900,configurable:true})
    ;(inst.term as any)._core._renderService={dimensions:{css:{cell:{width:8,height:15}}}}
    old.append(inst.el)
    TM.writeSnapshot(inst.id,lines('history',150),80,40,true);await flush(inst)
    inst.term.scrollLines(-30)
    Object.defineProperty(old,'clientHeight',{value:630})
    TM.refit(inst.id) // queues the old reading offset in xterm's write callback
    TM.unmountFrom(inst.id,old)
    TM.mountInto(inst.id,next)
    await flush(inst)
    expect(atBottom(inst)).toBe(true)
  })

  it('lets a new reading gesture cancel activation follow before the fresh snapshot arrives',async()=>{
    const inst=makeOpened('return-reading'),container=document.createElement('div')
    TM.writeSnapshot(inst.id,lines('old',150));await flush(inst)
    const frames:FrameRequestCallback[]=[]
    vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.push(cb);return frames.length})
    try{
      TM.mountInto(inst.id,container);await flush(inst)
      TM.pageView(inst.id,true)
      const position=viewportY(inst)
      frames.forEach(cb=>cb(0))
      TM.writeSnapshot(inst.id,lines('new',180));await flush(inst)
      expect(viewportY(inst)).toBe(position)
      expect(bufText(inst)).not.toContain('new-180')
      TM.scrollToBottom(inst.id);await flush(inst)
      expect(bufText(inst)).toContain('new-180')
    }finally{vi.unstubAllGlobals()}
  })

  it('does not unmount a terminal that already moved into a different split pane',()=>{
    const inst=makeOpened('moved-pane'),old=document.createElement('div'),next=document.createElement('div')
    old.append(inst.el)
    TM.mountInto(inst.id,next)
    TM.unmountFrom(inst.id,old)
    expect(next.contains(inst.el)).toBe(true)
    expect(inst.el.style.display).toBe('')
  })
})

describe('a session that goes on writing',()=>{
  // As tmux hands it over: the last `kept` rows of history and the screen, a style sent once where it changes.
  const kept=300,styles=['\x1b[31m','\x1b[0m\x1b[1;32m','\x1b[0m\x1b[48;5;236m','\x1b[0m','']
  const style=(i:number)=>i%7===3?'':styles[i%5]
  const row=(i:number)=>i%7===3?'':`${style(i)}${i%4?'  ':'● '}row ${i} ${'한글 단어 '.repeat(i%9)}`
  // The first row starts in the whole style the rows before it left on.
  const frame=(n:number,prompt:string)=>[Array.from({length:Math.max(0,n-kept)},(_,i)=>style(i)).join('')+row(Math.max(0,n-kept)),
    ...Array.from({length:Math.min(n,kept)-1},(_,k)=>row(Math.max(0,n-kept)+k+1)),
    '\x1b[0m\x1b[33m✻ Working…',...Array(38).fill('\x1b[39m'),'> '+prompt].join('\r\n')+`\r\x1b[${2+prompt.length}C\x1b[?25h`
  const drawn=(inst:ReturnType<typeof TM.create>,n:number)=>{
    const b=inst.term.buffer.active,out:string[]=[]
    for(let y=Math.max(0,b.length-n);y<b.length;y++){
      const line=b.getLine(y)!
      out.push(Array.from({length:line.length},(_,x)=>{const c=line.getCell(x)!;return `${c.getChars()||' '}${c.getFgColor()},${c.getBgColor()},${c.isBold()}`}).join('|'))
    }
    return out
  }
  const watched=(id:string)=>{
    const inst=makeOpened(id),writes:string[]=[],write=inst.term.write.bind(inst.term)
    inst.term.write=((data:string,done?:()=>void)=>{writes.push(data);write(data,done)}) as typeof inst.term.write
    return {inst,whole:()=>writes.filter(data=>data.includes('\x1b[3J')).length}
  }
  it('is drawn whole once, and every later frame ends as a whole one would',async()=>{
    const {inst,whole}=watched('grow')
    let n=100
    for(const [i,more] of [0,1,3,40,0,90,120,2,200,1].entries()){
      TM.writeSnapshot('grow',frame(n+=more,'go'.slice(0,i%3)),100,40,false,1)
      TM.writeScreen('grow',frame(n,'typing').split('\r\n').slice(-40).join('\r\n'),100,40,false,1)
      await flush(inst)
      const fresh=makeOpened(`fresh-${i}`)
      TM.writeSnapshot(fresh.id,frame(n,'typing'),100,40,false,1);await flush(fresh)
      const want=drawn(fresh,kept+40)
      expect(drawn(inst,want.length)).toEqual(want)
      expect([inst.term.buffer.active.cursorX,inst.term.buffer.active.cursorY]).toEqual([fresh.term.buffer.active.cursorX,fresh.term.buffer.active.cursorY])
      TM.destroy(fresh.id)
    }
    expect(whole()).toBe(1)
    expect(bufText(inst)).toContain('row 1 ')   // what tmux no longer hands over is still there to scroll to
  })
  it('adds to the end under a reader who is further up, and starts anew when nothing is shared',async()=>{
    const {inst,whole}=watched('read')
    TM.writeSnapshot('read',frame(400,''),100,40,false,1);await flush(inst)
    inst.term.scrollLines(-30)
    const top=()=>inst.term.buffer.active.getLine(viewportY(inst))!.translateToString(true),before=top()
    TM.writeSnapshot('read',frame(460,''),100,40,false,1);await flush(inst)
    expect([top(),bufText(inst).includes('row 459 ')]).toEqual([before,true])
    TM.scrollToBottom('read');await flush(inst)
    expect([atBottom(inst),whole()]).toEqual([true,1])
    TM.writeSnapshot('read',frame(5000,''),100,40,false,1);await flush(inst)
    expect([whole(),bufText(inst).includes('row 459 '),atBottom(inst)]).toEqual([2,false,true])
  })
  it('keeps the row being read when a new height draws it anew without the oldest rows',async()=>{
    const {inst,whole}=watched('taller'),container=document.createElement('div')
    Object.defineProperty(container,'clientWidth',{value:800})
    Object.defineProperty(container,'clientHeight',{value:600,configurable:true})
    ;(inst.term as any)._core._renderService={dimensions:{css:{cell:{width:8,height:15}}}}
    container.append(inst.el)
    for(const n of [300,480,660]){TM.writeSnapshot('taller',frame(n,''),100,40,true,1);await flush(inst)}
    inst.term.scrollLines(-60)
    const top=()=>inst.term.buffer.active.getLine(viewportY(inst))!.translateToString(true),before=top()
    Object.defineProperty(container,'clientHeight',{value:750})
    TM.refit('taller');await flush(inst)
    expect([inst.term.rows,whole(),top()]).toEqual([50,2,before])
  })
})
