import {create} from 'zustand'

/** The tab each pane of the workspace shows, the one in use first. */
export const useInView = create<{ids: string[]}>(() => ({ids: []}))

const BESIDE = 'agentboard:show-beside'
/** Show an open tab next to what is being read, which stays in view. */
export const showBeside = (id: string) => { window.dispatchEvent(new CustomEvent(BESIDE, {detail: id})) }
export function onBeside(listener: (id: string) => void) {
  const hear = (event: Event) => listener((event as CustomEvent<string>).detail)
  window.addEventListener(BESIDE, hear)
  return () => window.removeEventListener(BESIDE, hear)
}
