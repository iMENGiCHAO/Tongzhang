import test from 'node:test'
import assert from 'node:assert/strict'
import { Adapters } from './api-adapter'
import { formatLogDetail, formatLogDetailLine } from './log-detail'

test('A5 日志详情:JSON 对象必须格式化成可读文本,不能出现 [object Object]', () => {
  const detail = { action: 'create', voucherId: 12, tags: ['a', 'b'] }
  const text = formatLogDetail(detail)
  assert.notEqual(text, '[object Object]')
  assert.match(text, /"voucherId": 12/)
  assert.match(text, /"action": "create"/)
})

test('A5 日志详情:数组/字符串/空值', () => {
  assert.match(formatLogDetail([1, 2, 3]), /1/)
  assert.equal(formatLogDetail('纯文本'), '纯文本')
  assert.equal(formatLogDetail(null), '')
  assert.equal(formatLogDetail(undefined), '')
  assert.equal(formatLogDetail(''), '')
})

test('A5 日志详情:单行摘要压掉换行', () => {
  const line = formatLogDetailLine({ a: 1, b: { c: 2 } })
  assert.equal(line.includes('\n'), false)
  assert.match(line, /"a": 1/)
})

test('A5 契约:适配后的日志行带可读详情文本,且保留后端原字段', () => {
  const row = Adapters.logList({
    total: 1,
    page: 1,
    pageSize: 20,
    list: [{ id: 1, action: 'update', method: 'PATCH', path: '/vouchers/1', detail: { no: '1-001' } }],
  }).list[0]
  assert.deepEqual(row.detail, { no: '1-001' })
  assert.equal(row.detailText.includes('[object Object]'), false)
  assert.match(row.detailText, /"no": "1-001"/)
  assert.equal(row.detailTextLine.includes('\n'), false)
})
