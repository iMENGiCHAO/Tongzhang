import test from 'node:test'
import assert from 'node:assert/strict'
import { validateAnswer } from './ai-answer'

const ok = {
  answer: '2026-02 营业收入为 150,000.00 元。',
  periodKey: '2026-02',
  citations: [{ label: '利润表', deepLink: '/reports/income' }],
}

test('完整回答通过校验', () => {
  const out = validateAnswer(ok)
  assert.equal(out.ok, true)
})

for (const [name, bad] of [
  ['缺 periodKey', { ...ok, periodKey: undefined }],
  ['非法 periodKey', { ...ok, periodKey: '2026-13' }],
  ['空 answer', { ...ok, answer: '   ' }],
  ['缺 citations', { ...ok, citations: [] }],
  ['深链非白名单', { ...ok, citations: [{ label: 'x', deepLink: 'https://evil.example.com' }] }],
  ['深链为 javascript', { ...ok, citations: [{ label: 'x', deepLink: 'javascript:alert(1)' }] }],
]) {
  test(`拒绝不合规回答:${name}`, () => {
    const out = validateAnswer(bad)
    assert.equal(out.ok, false)
  })
}

test('回答中出现密钥样式内容必须拒答', () => {
  const out = validateAnswer({ ...ok, answer: '你的密钥是 sk-abcdef1234567890' })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'sensitive_content')
})

test('无法确定时明确拒答', () => {
  const out = validateAnswer({ answer: null, reason: 'insufficient_evidence' })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'insufficient_evidence')
})
