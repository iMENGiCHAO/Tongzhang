import test from 'node:test'
import assert from 'node:assert/strict'
import { parseStatementCsv } from './bank-statement'

test('标准中文表头与引号内逗号正确解析', () => {
  const rows = parseStatementCsv('日期,金额,摘要\r\n2026-02-01,"1,200.50","收到A, B公司款"\r\n2026-02-02,-25.30,"含""双引号""摘要"')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].amount, 1200.5)
  assert.equal(rows[0].memo, '收到A, B公司款')
  assert.equal(rows[0].date.toISOString().slice(0, 10), '2026-02-01')
  assert.equal(rows[1].memo, '含"双引号"摘要')
})

test('英文表头可用且保留收支方向', () => {
  const rows = parseStatementCsv('date,amount,memo\n2026-02-03,-0.01,payment')
  assert.equal(rows[0].amount, -0.01)
})

for (const [name, csv, message] of [
  ['缺表头', '2026-02-01,100,payment', /表头/],
  ['非法日期', '日期,金额,摘要\n2026-02-30,100,payment', /日期/],
  ['非数字金额', '日期,金额,摘要\n2026-02-01,abc,payment', /金额/],
  ['零金额', '日期,金额,摘要\n2026-02-01,0,payment', /金额/],
  ['超过两位小数', '日期,金额,摘要\n2026-02-01,1.234,payment', /金额/],
  ['未闭合引号', '日期,金额,摘要\n2026-02-01,100,"bad', /引号/],
] as const) {
  test(`${name}必须整批拒绝`, () => assert.throws(() => parseStatementCsv(csv), message))
}

test('超过10000行数据明确拒绝', () => {
  const csv = '日期,金额,摘要\n' + Array.from({ length: 10001 }, (_, i) => `2026-02-01,${i + 1},row${i}`).join('\n')
  assert.throws(() => parseStatementCsv(csv), /10000/)
})
