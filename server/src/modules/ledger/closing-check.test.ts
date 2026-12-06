import test from 'node:test'
import assert from 'node:assert/strict'
import { depreciationCheck, payrollCheck } from './closing-check'

/**
 * A6:结账清单只检查 4 项,漏提折旧/漏发工资也能结账 ——
 * 期末漏计折旧或工资 → 成本费用与负债少计,资产负债表与利润表不反映实际经营,却显示已结账。
 */

test('A6:本期存在应提资产但未计提折旧 → 不通过', () => {
  const r = depreciationCheck([], [{ assetId: 1, totalDep: 12000, accumulated: 0 }])
  assert.equal(r.pass, false)
  assert.equal(r.pending, 1)
  assert.ok(r.detail.includes('折旧'))
})

test('A6:全部候选资产均已计提折旧 → 通过', () => {
  const r = depreciationCheck(
    [{ assetId: 1 }, { assetId: 2 }],
    [{ assetId: 1, totalDep: 12000, accumulated: 0 }, { assetId: 2, totalDep: 6000, accumulated: 0 }],
  )
  assert.equal(r.pass, true)
  assert.equal(r.pending, 0)
  assert.ok(r.detail.includes('已计提折旧'))
})

test('A6:仅部分候选资产计提折旧 → 不通过并阻断结账', () => {
  const r = depreciationCheck(
    [{ assetId: 1 }],
    [{ assetId: 1, totalDep: 12000, accumulated: 0 }, { assetId: 2, totalDep: 6000, accumulated: 0 }],
  )
  assert.equal(r.pass, false)
  assert.equal(r.pending, 1)
  assert.ok(r.detail.includes('未计提折旧'))
})

test('A6:无应提资产(全部提足/本月新增)→ 通过,不阻断结账', () => {
  const r = depreciationCheck([], [])
  assert.equal(r.pass, true)
  assert.ok(r.detail.includes('无') || r.detail === '')
})

test('A6:资产已提足累计折旧 → 不计入待提数', () => {
  const r = depreciationCheck([], [{ assetId: 1, totalDep: 12000, accumulated: 12000 }])
  assert.equal(r.pass, true)
  assert.equal(r.pending, 0)
})

test('A6:工资批次已发放(status=3)→ 通过', () => {
  const r = payrollCheck({ status: 3 }, 5)
  assert.equal(r.pass, true)
})

test('A6:工资已计提未发放(status=2)→ 不通过', () => {
  const r = payrollCheck({ status: 2 }, 5)
  assert.equal(r.pass, false)
  assert.ok(r.detail.includes('发放'))
})

test('A6:工资批次仍在编辑(status=1)→ 不通过', () => {
  const r = payrollCheck({ status: 1 }, 5)
  assert.equal(r.pass, false)
})

test('A6:无工资批次但有在册员工 → 不通过(漏计提工资)', () => {
  const r = payrollCheck(null, 5)
  assert.equal(r.pass, false)
  assert.ok(r.detail.includes('工资'))
})

test('A6:无工资批次且无在册员工 → 通过(本期无工资可计)', () => {
  const r = payrollCheck(null, 0)
  assert.equal(r.pass, true)
})
