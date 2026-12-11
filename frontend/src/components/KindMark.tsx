import type {FileKind} from '../fileKinds'

/** A file kind's mark (TEX, PDF, MD …) in its colour. */
export const KindMark = ({kind}: {kind: FileKind}) =>
  <span className={`kind-mark kind-${kind.family}`} title={kind.name} aria-hidden="true">{kind.mark}</span>
