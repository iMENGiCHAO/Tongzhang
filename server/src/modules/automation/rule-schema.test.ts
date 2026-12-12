import test from 'node:test'
import assert from 'node:assert/strict'
import { validateRuleDefinition } from './rule-schema'

test('合法审批超时规则通过并规范化', () => {
  const out = validateRuleDefinition({
    action: 'approval_timeout_reminder',
    timezone: 'Asia/Shanghai',
    params: { entityType: 'voucher', timeoutHours: 24 },
  })
  assert.equal(out.ok, true)
  if (out.ok) {
    assert.equal(out.value.params.timeoutHours, 24)
  }
})

test('合法定时对账建议规则通过', () => {
  const out = validateRuleDefinition({
    action: 'reconciliation_suggestion',
    timezone: 'Asia/Shanghai',
    params: { accountId: 3, tolerance: 0.01 },
  })
  assert.equal(out.ok, true)
})

for (const bad of [
  { action: 'run_sql', params: {} },
  { action: 'eval_script', params: {} },
  { action: 'approval_timeout_reminder', params: {}, script: 'eval(1)' },
  { action: 'approval_timeout_reminder', params: { timeoutHours: -1 } },
  { action: 'approval_timeout_reminder', params: { timeoutHours: 99999 } },
  { action: 'approval_timeout_reminder', params: { entityType: 'voucher', timeoutHours: 24, note: 'eval(process)' } },
  { action: 'approval_timeout_reminder', params: { entityType: 'voucher', timeoutHours: 24, sql: 'DROP TABLE' } },
]) {
  test('非法规则定义被拒:' + JSON.stringify(bad), () => {
    assert.equal(validateRuleDefinition(bad).ok, false)
  })
}
