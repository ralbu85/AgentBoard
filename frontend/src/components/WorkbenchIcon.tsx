export type IconName = 'folder' | 'search' | 'plus' | 'minus' | 'close' | 'grip' | 'terminal' | 'tabs'
  | 'chevron-left' | 'chevron-right' | 'chevron-down' | 'chevron-up' | 'refresh' | 'area' | 'outline' | 'undo'
  | 'split-right' | 'split-down' | 'merge' | 'copy' | 'check' | 'download'
  | 'sidebar' | 'bell' | 'bell-off' | 'list' | 'mic' | 'stop' | 'keyboard' | 'send'
  | 'upload' | 'pencil' | 'trash' | 'diff' | 'file-plus' | 'folder-plus' | 'log' | 'play'
  | 'arrow-up' | 'arrow-down' | 'tidy' | 'note' | 'more' | 'eye' | 'eye-off'

// Line icons, one stroke weight, for every control of the app: no emoji or
// symbol characters, which each OS draws its own way. The containing controls
// supply accessible names.
export function WorkbenchIcon({name}: {name: IconName}) {
  return <svg className="workbench-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {name==='folder'&&<path d="M2.5 5.5a1 1 0 0 1 1-1h4l2 2h7a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/>}
    {name==='search'&&<><circle cx="8.5" cy="8.5" r="5"/><path d="m12.5 12.5 4 4"/></>}
    {name==='plus'&&<path d="M10 4v12M4 10h12"/>}
    {name==='minus'&&<path d="M4 10h12"/>}
    {name==='close'&&<path d="m5.5 5.5 9 9m0-9-9 9"/>}
    {name==='grip'&&<path d="M7 5h.01M13 5h.01M7 10h.01M13 10h.01M7 15h.01M13 15h.01" strokeWidth="2.5"/>}
    {name==='terminal'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="m6 7 3 3-3 3m5 0h3"/></>}
    {name==='tabs'&&<><rect x="3" y="6" width="11" height="11" rx="2"/><path d="M7 3h8a2 2 0 0 1 2 2v8"/></>}
    {name==='chevron-left'&&<path d="m12 5-5 5 5 5"/>}
    {name==='chevron-right'&&<path d="m8 5 5 5-5 5"/>}
    {name==='chevron-down'&&<path d="m5 8 5 5 5-5"/>}
    {name==='chevron-up'&&<path d="m5 12 5-5 5 5"/>}
    {name==='refresh'&&<><path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6"/><path d="M16.5 3.5v3.5H13"/></>}
    {name==='note'&&<><path d="M4 4.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-5.5L7 17.5v-3H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z"/><path d="M6.5 8h7M6.5 11h4.5"/></>}
    {name==='area'&&<rect x="3.5" y="4.5" width="13" height="11" rx="1.5" strokeDasharray="2.6 2.2"/>}
    {name==='outline'&&<><path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5"/><path d="M3.75 5.5h.01M3.75 10h.01M3.75 14.5h.01" strokeWidth="2.4"/></>}
    {name==='undo'&&<><path d="M7.5 11.5 3.5 7.5l4-4"/><path d="M3.5 7.5h8.5a4.5 4.5 0 0 1 0 9H9"/></>}
    {name==='split-right'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M10 3.5v13"/></>}
    {name==='split-down'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M2.5 10h15"/></>}
    {name==='merge'&&<rect x="2.5" y="3.5" width="15" height="13" rx="2"/>}
    {name==='copy'&&<><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></>}
    {name==='check'&&<path d="m4.5 10.5 3.5 3.5 7.5-8"/>}
    {name==='download'&&<path d="M10 3.5v9.5m-4-4 4 4 4-4M4 16.5h12"/>}
    {name==='sidebar'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M7.5 3.5v13"/></>}
    {name==='bell'&&<><path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5H4z"/><path d="M8.5 17.2h3"/></>}
    {name==='bell-off'&&<><path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5H4z"/><path d="M8.5 17.2h3M3.5 3.5l13 13"/></>}
    {name==='list'&&<><path d="M8 6h8.5M8 10h8.5M8 14h8.5"/><path d="M4 6h.01M4 10h.01M4 14h.01" strokeWidth="2.4"/></>}
    {name==='mic'&&<><rect x="7.5" y="2.5" width="5" height="9.5" rx="2.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/></>}
    {name==='stop'&&<rect x="5.5" y="5.5" width="9" height="9" rx="1.5" fill="currentColor"/>}
    {name==='keyboard'&&<><rect x="2" y="5" width="16" height="10" rx="2"/><path d="M5.5 8.3h.01M8.5 8.3h.01M11.5 8.3h.01M14.5 8.3h.01" strokeWidth="2"/><path d="M7 11.8h6"/></>}
    {name==='send'&&<path d="M10 15.5V5m-4.5 4.5L10 5l4.5 4.5"/>}
    {name==='upload'&&<path d="M10 16V6.5m-4 4 4-4 4 4M4 3.5h12"/>}
    {name==='pencil'&&<><path d="M12.5 4.5l3 3L7 16H4v-3z"/><path d="m11 6 3 3"/></>}
    {name==='trash'&&<><path d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5"/><path d="M5 5.5l.8 10.1a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L15 5.5"/></>}
    {name==='diff'&&<path d="M4.5 7h11l-3-3M15.5 13h-11l3 3"/>}
    {name==='file-plus'&&<><path d="M11.5 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7z"/><path d="M11.5 3v4h4M10 9.5v5M7.5 12h5"/></>}
    {name==='folder-plus'&&<><path d="M2.5 5.5a1 1 0 0 1 1-1h4l2 2h7a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z"/><path d="M10 9v5M7.5 11.5h5"/></>}
    {name==='log'&&<><path d="M5.5 3h6l3 3v11h-9z"/><path d="M11.5 3v3h3M8 10h4.5M8 13h4.5"/></>}
    {name==='play'&&<path d="M6.5 4.5v11l9-5.5z" fill="currentColor"/>}
    {name==='more'&&<path d="M5 10h.01M10 10h.01M15 10h.01" strokeWidth="2.6"/>}
    {(name==='eye'||name==='eye-off')&&<><path d="M2.5 10S5.5 5 10 5s7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.2"/></>}
    {name==='eye-off'&&<path d="m4 16.5 12-13"/>}
    {name==='arrow-up'&&<path d="M10 16V4m-5 5 5-5 5 5"/>}
    {name==='arrow-down'&&<path d="M10 4v12m-5-5 5 5 5-5"/>}
    {name==='tidy'&&<path d="M3.5 5h13M6.5 8.5h10M6.5 12h10M3.5 15.5h13"/>}
  </svg>
}
