import { expect, test } from 'vitest'

import { csvRows } from './csv'

test('reads quoted fields, doubled quotes and line ends inside them', () => {
  expect(csvRows('sku,name\r\n1,"Tea, green"\r\n2,"the ""best"" one\nof two"\r\n')).toEqual([
    ['sku', 'name'],
    ['1', 'Tea, green'],
    ['2', 'the "best" one\nof two'],
  ])
})

test('takes the separator the file uses', () => {
  expect(csvRows('name;price\nTea;8,50')).toEqual([
    ['name', 'price'],
    ['Tea', '8,50'],
  ])
  expect(csvRows('a\tb, c\n1\t2', true)).toEqual([
    ['a', 'b, c'],
    ['1', '2'],
  ])
})

test('is no table with one column, an open quote or too many rows', () => {
  expect(csvRows('just a line\nand another')).toBeNull()
  expect(csvRows('')).toBeNull()
  expect(csvRows('a,b\n1,"open')).toBeNull()
  expect(csvRows('a,b\n' + '1,2\n'.repeat(2001))).toBeNull()
})
