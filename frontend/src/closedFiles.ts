import {useEffect} from 'react'
import {create} from 'zustand'

/** The files closed last in each workspace, on this device: closing one costs
 *  nothing when it is a click away. (The store notes them; it mustn't be imported here.) */

export interface ClosedFile {path: string; name: string}
const KEEP = 20, KEY = 'agentboard.closed.'
const useLists = create<Record<string, ClosedFile[]>>(() => ({}))
const NONE: ClosedFile[] = []

function kept(workspace: string): ClosedFile[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY + workspace) || '[]')
    return Array.isArray(list) ? list.filter(one => typeof one?.path === 'string' && typeof one?.name === 'string') : NONE
  } catch { return NONE }
}

export function noteClosed(workspace: string, {path, name}: ClosedFile) {
  const list = [{path, name}, ...(useLists.getState()[workspace] || kept(workspace)).filter(one => one.path !== path)].slice(0, KEEP)
  useLists.setState({[workspace]: list})
  try { localStorage.setItem(KEY + workspace, JSON.stringify(list)) } catch { /* kept for this page */ }
}

/** Newest first; one open again is left out where they are shown. */
export function useClosedFiles(workspace: string): ClosedFile[] {
  const list = useLists(lists => lists[workspace])
  useEffect(() => { if (!list) useLists.setState({[workspace]: kept(workspace)}) }, [workspace, list])
  return list || NONE
}
