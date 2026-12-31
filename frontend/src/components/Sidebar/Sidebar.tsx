import { Slide } from '../Slide'
import { FolderList } from './FolderList'
interface Props { visible: boolean; onClose: () => void; width?: number; desktop: boolean }

export function Sidebar({ visible, onClose, width, desktop }: Props) {
  if (!desktop) return <Slide open={visible} from="left" label="워크스페이스" onClose={onClose}>
    <aside className="sidebar workspace-sidebar" aria-label="워크스페이스 현황"><FolderList onSelect={onClose} /></aside>
  </Slide>
  if (!visible) return null
  return <aside className="sidebar workspace-sidebar" aria-label="워크스페이스 현황" style={width ? { width } : undefined}><FolderList /></aside>
}
