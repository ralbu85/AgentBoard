import {beforeEach,expect,it} from 'vitest'
import {besidePane,leaves,mapTree,moveTab,newLeaf,readLayout,saveLayout,syncTree,type SplitNode} from './layout'
beforeEach(()=>localStorage.clear())
it('splits two tabs and restores direction, ratio and each pane selection',()=>{
  const original=newLeaf(['terminal:1','file.pdf'],'file.pdf')
  let tree=moveTab(original,'file.pdf',original.id,'right') as SplitNode
  expect(tree.direction).toBe('horizontal')
  tree={...tree,ratio:.65}
  saveLayout('a',tree)
  const restored=readLayout('a',['terminal:1','file.pdf'],'file.pdf') as SplitNode
  expect(restored.ratio).toBe(.65)
  expect(leaves(restored).map(p=>p.activeTabId)).toEqual(['terminal:1','file.pdf'])
  expect(readLayout('b',['other'],'other').type).toBe('leaf')
})
it('moves tabs between panes and collapses empty splits without losing other tabs',()=>{
  const original=newLeaf(['a','b','c'],'a')
  const split=moveTab(original,'b',original.id,'bottom')
  const target=leaves(split).find(p=>p.tabIds.includes('a'))!
  const merged=moveTab(split,'b',target.id,'center')
  expect(merged.type).toBe('leaf')
  expect(leaves(merged).flatMap(p=>p.tabIds).sort()).toEqual(['a','b','c'])
})
it('adds new files to the focused pane and preserves order while pruning closed tabs',()=>{
  const original=newLeaf(['a','b'],'a')
  const split=moveTab(original,'b',original.id,'right')
  const right=leaves(split).find(p=>p.tabIds.includes('b'))!
  const next=syncTree(split,['a','b','c'],'c',right.id)
  expect(leaves(next).find(p=>p.id===right.id)?.tabIds).toEqual(['b','c'])
  const closed=syncTree(next,['b','c'],'c',right.id)
  expect(closed.type).toBe('leaf')
})
it('puts a file named in a conversation beside it, where files are shown, and never over another conversation',()=>{
  const one=newLeaf(['terminal:1','a.md'],'terminal:1')
  expect(besidePane(one,one.id,one.id)).toBe(one.id)
  const two=moveTab(one,'a.md',one.id,'right'),[left,right]=leaves(two)
  expect(besidePane(two,left.id,left.id)).toBe(right.id)
  const other=syncTree(two,['terminal:1','a.md','terminal:2'],'terminal:2',right.id)
  expect(besidePane(other,left.id,right.id)).toBe(left.id)
  // Of several panes with files, the one in use.
  const three=moveTab(syncTree(two,['terminal:1','a.md','b.md'],'b.md',right.id),'b.md',right.id,'bottom'),low=leaves(three).find(p=>p.tabIds.includes('b.md'))!
  expect([besidePane(three,left.id,left.id),besidePane(three,left.id,low.id)]).toEqual([right.id,low.id])
})
it('rejects malformed persisted layouts',()=>{
  localStorage.setItem('agentboard.layout.a',JSON.stringify({type:'split',id:'bad',ratio:9,children:[]}))
  expect(readLayout('a',['a'],'a').type).toBe('leaf')
})
