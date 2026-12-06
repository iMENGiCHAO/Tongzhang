import test from 'node:test'
import assert from 'node:assert/strict'
import { toolArgSchemas, validateToolArgs, TOOL_NAMES } from './guards'
import { summarizeArgs, redact } from './audit'
import { McpQuota } from './quota'

/**
 * A35:MCP 工具缺少参数约束、调用配额与调用审计 ——
 * 智能体可以传任意参数(如月份 999、页码 -1、十万行分录)打穿后端;
 * 且 AI「看了什么、做了什么」没有任何留痕,财务合规上不可接受。
 */

test('A35:十个工具全部登记了参数 schema', () => {
  assert.equal(TOOL_NAMES.length, 10)
  for (const n of TOOL_NAMES) {
    assert.ok(toolArgSchemas[n], `${n} 缺少参数 schema`)
  }
})

test('A35:月份非法(0/13/小数)被拒绝', () => {
  assert.equal(validateToolArgs('get_cash_flow', { year: 2026, month: 0 }).ok, false)
  assert.equal(validateToolArgs('get_cash_flow', { year: 2026, month: 13 }).ok, false)
  assert.equal(validateToolArgs('get_cash_flow', { year: 2026, month: 2.5 }).ok, false)
  assert.equal(validateToolArgs('get_cash_flow', { year: 2026, month: 2 }).ok, true)
})

test('A35:分页参数越界被拒绝(页码≥1,每页≤200)', () => {
  assert.equal(validateToolArgs('query_vouchers', { page: 0 }).ok, false)
  assert.equal(validateToolArgs('query_vouchers', { pageSize: 5000 }).ok, false)
  assert.equal(validateToolArgs('query_vouchers', { page: 1, pageSize: 20 }).ok, true)
})

test('A35:日期格式非法被拒绝', () => {
  assert.equal(validateToolArgs('query_vouchers', { from: '2026/01/01' }).ok, false)
  assert.equal(validateToolArgs('query_vouchers', { from: '2026-01-01' }).ok, true)
})

test('A35:凭证分录行数与金额有上限', () => {
  const many = Array.from({ length: 500 }, () => ({ summary: 'x', subjectCode: '100201', debit: 1 }))
  assert.equal(validateToolArgs('create_voucher', { date: '2026-02-01', entries: many }).ok, false)
  const negative = [{ summary: 'x', subjectCode: '100201', debit: -5 }, { summary: 'x', subjectCode: '100201', credit: -5 }]
  assert.equal(validateToolArgs('create_voucher', { date: '2026-02-01', entries: negative }).ok, false)
  const ok = [{ summary: 'x', subjectCode: '100201', debit: 5 }, { summary: 'x', subjectCode: '100201', credit: 5 }]
  assert.equal(validateToolArgs('create_voucher', { date: '2026-02-01', entries: ok }).ok, true)
})

test('A35:未知参数被拒绝(防模型幻觉字段)', () => {
  assert.equal(validateToolArgs('list_periods', { foo: 'bar' }).ok, false)
})

test('A35:审计摘要不含明文敏感字段', () => {
  const s = summarizeArgs('create_voucher', {
    date: '2026-02-01',
    memo: '发工资',
    password: 'secret123',
    entries: [{ summary: '工资', subjectCode: '560204', debit: 100, credit: 0 }],
  })
  assert.equal(JSON.stringify(s).includes('secret123'), false, '不得落明文口令')
  assert.equal(s.entryCount, 1)
  assert.ok(Array.isArray(s.subjects))
})

test('A35:脱敏函数覆盖常见敏感键名', () => {
  const out: any = redact({ password: 'a', token: 'b', idCard: 'c', bankAccount: 'd', note: 'ok' })
  assert.equal(out.note, 'ok')
  for (const k of ['password', 'token', 'idCard', 'bankAccount']) {
    assert.equal(out[k], '[REDACTED]', `${k} 未脱敏`)
  }
})

test('A35:配额超限后拒绝,并给出重试秒数', () => {
  const q = new McpQuota({ limit: 3, windowMs: 60_000 })
  assert.equal(q.check('u1').allowed, true)
  assert.equal(q.check('u1').allowed, true)
  assert.equal(q.check('u1').allowed, true)
  const denied = q.check('u1')
  assert.equal(denied.allowed, false)
  assert.ok(denied.retryAfterSec > 0)
  // 不同调用方互不影响
  assert.equal(q.check('u2').allowed, true)
})
