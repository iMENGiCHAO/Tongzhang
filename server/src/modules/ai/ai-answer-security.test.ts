import test from 'node:test'
import assert from 'node:assert/strict'
import { validateAnswer } from './ai-answer'

const ok = {
  answer: '2026-02 营业收入 150,000.00 元。',
  periodKey: '2026-02',
  citations: [{ label: '利润表', deepLink: '/reports/income' }],
}

test('编码后的路径穿越必须被拒', () => {
  for (const link of ['/vouchers/..%2fadmin', '/vouchers/%2e%2e/admin', '/vouchers/..%5cadmin', '/vouchers/%252e%252e/admin']) {
    const out = validateAnswer({ ...ok, citations: [{ label: 'x', deepLink: link }] })
    assert.equal(out.ok, false, `${link} 不应通过`)
  }
})

test('正常带查询串的深链仍可用', () => {
  const out = validateAnswer({ ...ok, citations: [{ label: 'x', deepLink: '/vouchers?status=1' }] })
  assert.equal(out.ok, true)
})
