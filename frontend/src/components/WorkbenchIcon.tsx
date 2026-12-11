export type IconName = 'folder' | 'search' | 'plus' | 'minus' | 'close' | 'grip' | 'terminal' | 'tabs'
  | 'chevron-left' | 'chevron-right' | 'refresh' | 'area' | 'outline' | 'undo'
  | 'split-right' | 'split-down' | 'merge' | 'copy' | 'check' | 'download'

// Line icons, one stroke weight, for every control of the workbench. The
// containing controls supply accessible names.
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
    {name==='refresh'&&<><path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6"/><path d="M16.5 3.5v3.5H13"/></>}
    {name==='area'&&<rect x="3.5" y="4.5" width="13" height="11" rx="1.5" strokeDasharray="2.6 2.2"/>}
    {name==='outline'&&<><path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5"/><path d="M3.75 5.5h.01M3.75 10h.01M3.75 14.5h.01" strokeWidth="2.4"/></>}
    {name==='undo'&&<><path d="M7.5 11.5 3.5 7.5l4-4"/><path d="M3.5 7.5h8.5a4.5 4.5 0 0 1 0 9H9"/></>}
    {name==='split-right'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M10 3.5v13"/></>}
    {name==='split-down'&&<><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="M2.5 10h15"/></>}
    {name==='merge'&&<rect x="2.5" y="3.5" width="15" height="13" rx="2"/>}
    {name==='copy'&&<><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></>}
    {name==='check'&&<path d="m4.5 10.5 3.5 3.5 7.5-8"/>}
    {name==='download'&&<path d="M10 3.5v9.5m-4-4 4 4 4-4M4 16.5h12"/>}
  </svg>
}
