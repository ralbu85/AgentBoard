import {createRoot} from 'react-dom/client'
import {CutName, FileName} from '../src/components/FileName'
import {HoverTip} from '../src/components/HoverTip'
import '../src/index.css'

// Made-up names in the rows they stand in, at the widths a side column gives them.
const NAMES = ['축계_FMEA 연계_rev.1.0_KIMM_1217.xlsx', 'supplementary-results_final_v12.tar.gz', '연구계획서 최종수정본 2차.docx']
const rows = [120, 180, 240].flatMap(width => NAMES.map(name => ({name, width})))
createRoot(document.getElementById('root')!).render(<>
  <HoverTip />
  {rows.map(({name, width}, i) => <div key={i} className="tree-row tree-file" data-tip={name} data-tip-cut style={{width, padding: 0}}>
    <span className="tree-label"><span className="tree-size">12.3 KB</span><span className="tree-name"><FileName name={name} /></span></span>
  </div>)}
  <div className="tree-row tree-file" data-tip="a.md" data-tip-cut style={{width: 240, padding: 0}}><span className="tree-label"><span className="tree-size">1 KB</span><span className="tree-name"><FileName name="a.md" /></span></span></div>
  <div id="tab" style={{width: 110}}><CutName name={NAMES[0]} /></div>
</>)
