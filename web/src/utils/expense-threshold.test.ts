import test from 'node:test'
import assert from 'node:assert/strict'
import client from '../api/client'
import { useGmThreshold } from '../composables/use-gm-threshold'
import {
  DEFAULT_GM_EXPENSE_THRESHOLD,
  normalizeThreshold,
  buildThresholdRuleText,
  buildThresholdStageLabel,
} from './expense-threshold'

test('A22 阈值文案:按账套参数动态生成,不再写死 5000', () => {
  assert.equal(DEFAULT_GM_EXPENSE_THRESHOLD, 5000)
  assert.equal(buildThresholdRuleText(5000), '④ 金额 < 5000 直走财务,≥ 5000 须总经理审批。')
  assert.equal(buildThresholdStageLabel(5000), '≥ ¥5000 必走')
  assert.equal(buildThresholdRuleText(12000), '④ 金额 < 12000 直走财务,≥ 12000 须总经理审批。')
  assert.equal(buildThresholdStageLabel(12000), '≥ ¥12000 必走')
})

test('A22 阈值文案:非法值回落到默认 5000', () => {
  assert.equal(normalizeThreshold(undefined), 5000)
  assert.equal(normalizeThreshold(null), 5000)
  assert.equal(normalizeThreshold('abc'), 5000)
  assert.equal(normalizeThreshold(-1), 5000)
  assert.equal(normalizeThreshold(0), 0)
  assert.equal(normalizeThreshold('8000'), 8000)
})

test('A22 契约:接口返回真实阈值时页面用真实值', async () => {
  const originalGet = client.get
  ;(client as unknown as { get: unknown }).get = async () => ({ gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
  try {
    const { threshold, ruleText, stageLabel, load } = useGmThreshold()
    await load()
    assert.equal(threshold.value, 12000)
    assert.match(ruleText.value, /12000/)
    assert.equal(stageLabel.value, '≥ ¥12000 必走')
  } finally {
    ;(client as unknown as { get: unknown }).get = originalGet
  }
})

test('A22 契约:阈值必须取自只读规则端点,不能依赖仅管理员可读的完整参数接口', async () => {
  const originalGet = client.get
  const requested: string[] = []
  ;(client as unknown as { get: unknown }).get = async (url: string) => {
    requested.push(url)
    if (url === '/tenants/current/params') throw new Error('Request failed with status code 403')
    return { gmExpenseThreshold: 8000 }
  }
  try {
    const { threshold, load } = useGmThreshold()
    await load()
    assert.equal(threshold.value, 8000, '员工也应看到真实阈值')
    assert.ok(requested.includes('/tenants/current/expense-rule'), `应请求规则端点,实际:${requested.join(',')}`)
  } finally {
    ;(client as unknown as { get: unknown }).get = originalGet
  }
})

test('A22 契约:普通员工无权限(403)时回退默认 5000,不白屏', async () => {
  const originalGet = client.get
  ;(client as unknown as { get: unknown }).get = async () => {
    throw new Error('Request failed with status code 403')
  }
  try {
    const { threshold, ruleText, stageLabel, load } = useGmThreshold()
    await load()
    assert.equal(threshold.value, 5000)
    assert.match(ruleText.value, /5000/)
    assert.equal(stageLabel.value, '≥ ¥5000 必走')
  } finally {
    ;(client as unknown as { get: unknown }).get = originalGet
  }
})
