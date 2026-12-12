import test from 'node:test'
import assert from 'node:assert/strict'
import { NotFoundException, BadRequestException } from '@nestjs/common'
import { AutomationService } from './automation.service'
import { NotificationEmitter } from '../notification/notification-emitter'
import { NotificationService } from '../notification/notification.service'

function harness(rulesOverride?: any[]) {
  const rules = rulesOverride ?? [{ id: 1, tenantId: 1, code: 'timeout', name: '超时提醒', version: 1, enabled: true, definition: { action: 'approval_timeout_reminder', timezone: 'Asia/Shanghai', params: { entityType: 'voucher', timeoutHours: 24 } } }]
  const runs: any[] = []
  const notifications: any[] = []
  let uniqueHit = false
  const prisma: any = {
    user: { findMany: async () => [{ id: 7, userRoles: [{ role: { permissions: ['voucher:audit'] } }] }] },
    automationRule: {
      findFirst: async ({ where }: any) => rules.find((r) => r.id === where.id && r.tenantId === where.tenantId) || null,
      findMany: async ({ where }: any) => rules.filter((r) => r.tenantId === where.tenantId),
      create: async ({ data }: any) => ({ id: 9, ...data }),
    },
    automationRun: {
      findUnique: async ({ where }: any) => { const k = where.tenantId_ruleId_version_periodKey; return runs.find((r) => r.tenantId === k.tenantId && r.ruleId === k.ruleId && r.version === k.version && r.periodKey === k.periodKey) || null },
      create: async ({ data }: any) => { if (uniqueHit) { const e: any = new Error('Unique constraint failed'); e.code = 'P2002'; throw e } runs.push({ ...data }); return { ...data } },
      update: async ({ where, data }: any) => { const r = runs.find((x) => x.id === where.id); if (r) Object.assign(r, data); return r },
      findMany: async ({ where }: any) => runs.filter((r) => r.tenantId === where.tenantId && r.ruleId === where.ruleId),
    },
    voucher: { findMany: async () => [{ id: 11, no: '记-1', status: 1, date: new Date('2026-02-01') }] },
    notification: { createMany: async ({ data }: any) => { notifications.push(...data); return { count: data.length } } },
  }
  NotificationEmitter.init(new NotificationService(prisma as any))
  return { service: new AutomationService(prisma), runs, notifications, setUniqueHit: (v: boolean) => { uniqueHit = v } }
}

test('periodKey 必须是合法 YYYY-MM,不接受任意字符串', async () => {
  const { service } = harness()
  await assert.rejects(() => service.run(1, 1, 'anything'), BadRequestException)
  await assert.rejects(() => service.run(1, 1, '2026-13'), BadRequestException)
  await assert.rejects(() => service.dryRun(1, 1, ''), BadRequestException)
})

test('并发撞唯一键时返回 already_run 而不是 500', async () => {
  const { service, setUniqueHit } = harness()
  setUniqueHit(true)
  const out = await service.run(1, 1, '2026-02')
  assert.equal(out.executed, false)
  assert.equal(out.reason, 'already_run')
})

test('禁用规则不得运行', async () => {
  const rules = [{ id: 1, tenantId: 1, code: 'timeout', name: 'x', version: 1, enabled: false, definition: { action: 'approval_timeout_reminder', timezone: 'Asia/Shanghai', params: { entityType: 'voucher', timeoutHours: 24 } } }]
  const { service } = harness(rules)
  await assert.rejects(() => service.run(1, 1, '2026-02'), /禁用/)
})

test('非法时区规则不得创建', async () => {
  const { service } = harness([])
  await assert.rejects(() => service.createRule(1, {
    code: 'bad_tz', name: 'x',
    definition: { action: 'approval_timeout_reminder', timezone: 'Not/AZone', params: { entityType: 'voucher', timeoutHours: 24 } },
  }), /时区/)
})

test('未实现动作不得记为 success', async () => {
  const rules = [{ id: 1, tenantId: 1, code: 'recon', name: 'x', version: 1, enabled: true, definition: { action: 'reconciliation_suggestion', timezone: 'Asia/Shanghai', params: { accountId: 1, tolerance: 0.01 } } }]
  const { service } = harness(rules)
  const out = await service.run(1, 1, '2026-02')
  assert.equal(out.executed, false)
  assert.equal(out.reason, 'action_not_implemented')
})

test('history 跨账套返回404而不是空数组', async () => {
  const { service } = harness()
  await assert.rejects(() => service.history(2, 1), NotFoundException)
})
