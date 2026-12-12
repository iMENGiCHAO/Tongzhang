import test from 'node:test'
import assert from 'node:assert/strict'
import { SystemService } from './system.service'

/**
 * 报销规则只读端点回归:
 * 员工/出纳/老板需要看到「多少金额需要总经理审批」这条规则,
 * 但 GET /tenants/current/params 只允许 md:manage/system:user,
 * 导致前端只能硬回退 5000;若管理员改成 8000,员工看到的是错规则。
 */

function makeService(params: Record<string, unknown> | null) {
  const prisma = {
    tenant: { findUniqueOrThrow: async () => ({ params }) },
  }
  return new SystemService(prisma as any, {} as any)
}

test('规则端点只暴露审批阈值,不泄露税率等其它配置', async () => {
  const svc = makeService({ gmExpenseThreshold: 8000, defaultTaxRate: 0.09, secretFlag: 'x' })
  const rule = await svc.getExpenseRule(1)
  assert.equal(rule.gmExpenseThreshold, 8000, '必须返回账套真实阈值')
  assert.deepEqual(Object.keys(rule).sort(), ['gmExpenseThreshold'], '只暴露审批阈值')
})

test('未配置阈值时返回默认 5000', async () => {
  const svc = makeService(null)
  const rule = await svc.getExpenseRule(1)
  assert.equal(rule.gmExpenseThreshold, 5000)
})

test('阈值非法(负数/非数字)时回落默认值,不把脏数据发给前端', async () => {
  const bad = makeService({ gmExpenseThreshold: -1 })
  assert.equal((await bad.getExpenseRule(1)).gmExpenseThreshold, 5000)
  const bad2 = makeService({ gmExpenseThreshold: 'abc' })
  assert.equal((await bad2.getExpenseRule(1)).gmExpenseThreshold, 5000)
})
