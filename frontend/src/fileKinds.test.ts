import {expect, it} from 'vitest'
import {kindOfName, kindOfTab} from './fileKinds'
import type {ViewerTab} from './store'

it('names a file by what it is, with one colour per family', () => {
  expect(kindOfName('main.tex')).toMatchObject({mark: 'TEX', family: 'tex'})
  expect(kindOfName('refs.bib')).toMatchObject({mark: 'BIB', family: 'tex'})
  expect(kindOfName('Main.PDF')).toMatchObject({mark: 'PDF', family: 'pdf'})
  expect(kindOfName('lecture.qmd')).toMatchObject({mark: 'QMD', family: 'doc'})
  expect(kindOfName('slides.html').family).toBe('web')
  expect(kindOfName('analysis.ipynb')).toMatchObject({mark: 'NB', family: 'nb'})
  expect(kindOfName('fig.png')).toMatchObject({mark: 'IMG', family: 'image'})
  // A program we don't name keeps its extension; a file without one is a file.
  expect(kindOfName('build.gradle')).toMatchObject({mark: 'GRAD', family: 'code'})
  expect(kindOfName('Makefile')).toMatchObject({mark: 'FILE', family: 'plain'})
  const tab = (t: Partial<ViewerTab>) => ({id: 'x', name: 'x', path: '/x', content: '', type: 'code', lang: '', ...t}) as ViewerTab
  expect(kindOfTab(tab({type: 'browser', name: 'example.org'})).mark).toBe('WEB')
  expect(kindOfTab(tab({type: 'diff'})).mark).toBe('DIFF')
  expect(kindOfTab(tab({id: 'log:3', name: '전체 로그'})).mark).toBe('LOG')
})
