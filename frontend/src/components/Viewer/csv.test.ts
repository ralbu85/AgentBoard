import {expect, it} from 'vitest'
import {delimiterOf, parseCsv} from './csv'
import {columnName, hasHeader} from './DataTable'

it('reads quoted fields with delimiters, doubled quotes and line breaks', () => {
  const text = '\ufeff선박,"메모, 비고",연료\r\n한빛호,"1행\n2행",12.5\n"따옴표 ""안""",,7\n'
  expect(parseCsv(text, ',')).toEqual({rows: [['선박', '메모, 비고', '연료'], ['한빛호', '1행\n2행', '12.5'], ['따옴표 "안"', '', '7']], more: false})
  expect(parseCsv('a,b\n1,2\n3,4\n5,6', ',', 2)).toEqual({rows: [['a', 'b'], ['1', '2']], more: true})
  expect(parseCsv('last,line', ',').rows).toEqual([['last', 'line']])
})

it('finds the delimiter the file uses', () => {
  expect(delimiterOf('a;b;c\n1,5;2;3', 'data.csv')).toBe(';')   // Excel where ',' is the decimal mark
  expect(delimiterOf('"x,y";b\n', 'data.csv')).toBe(';')        // a quoted comma doesn't count
  expect(delimiterOf('a,b', 'data.tsv')).toBe('\t')
  expect(delimiterOf('only', 'data.csv')).toBe(',')
})

it('names columns as a spreadsheet does and knows a row of names', () => {
  expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
  expect(hasHeader([['method', 'rmse'], ['LQR', '0.214']])).toBe(true)
  expect(hasHeader([['1', '2'], ['3', '4']])).toBe(false)
  expect(hasHeader([['a', ''], ['b', 'c']])).toBe(false)
  expect(hasHeader([['only one row']])).toBe(false)
})
