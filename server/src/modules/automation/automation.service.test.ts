import test from 'node:test'
import assert from 'node:assert/strict'
import { NotFoundException } from '@nestjs/common'
import { AutomationService } from './automation.service'
import { NotificationEmitter } from '../notification/notification-emitter'
import { NotificationService } from '../notification/notification.service'

function harness() {
  const rules = [{ id: 1, tenantId: 1, code: 'timeout', name: '超时提醒', version: 2, definition: { action: 'approval_timeout_reminder', timezone: 'Asia/Shanghai', params: { entityType: 'voucher', timeoutHours: 24 } }, enabled: true }]
  const runs: any[] = []
  const notifications: any[] = []
  const prisma: any = {
    user: { findMany: async () => [{ id: 7, userRoles: [{ role: { permissions: ['voucher:audit'] } }] }] },
    automationRule: {
      findFirst: async ({ where }: any) => rules.find((r) => r.id === where.id && r.tenantId === where.tenantId) || null,
      findMany: async ({ where }: any) => rules.filter((r) => r.tenantId === where.tenantId),
      create: async ({ data }: any) => ({ id: 2, ...data }),
    },
    automationRun: {
      findUnique: async ({ where }: any) => { const k = where.tenantId_ruleId_version_periodKey; return runs.find((r) => r.tenantId === k?.tenantId && r.ruleId === k?.ruleId && r.version === k?.version && r.periodKey === k?.periodKey) || null },
      create: async ({ data }: any) => { const row = { id: runs.length + 1, ...data }; runs.push(row); return { ...row } },
      update: async ({ where, data }: any) => { const r = runs.find((x) => x.id === where.id); if (r) Object.assign(r, data); return r },
      findMany: async ({ where }: any) => runs.filter((r) => r.tenantId === where.tenantId && r.ruleId === where.ruleId),
    },
    voucher: { findMany: async () => [{ id: 11, no: '记-1', status: 1, date: new Date('2026-02-01') }] },
    notification: { createMany: async ({ data }: any) => { notifications.push(...data); return { count: data.length } } },
    $transaction: async (fn: any) => fn(prisma),
  }
  const notificationService = new NotificationService(prisma as any)
  NotificationEmitter.init(notificationService)
  return { service: new AutomationService(prisma), runs, notifications, rules }
}

test('试运行返回影响摘要但不写库、不发通知', async () => {
  const { service, runs, notifications } = harness()
  const out = await service.dryRun(1, 1, '2026-02')
  assert.equal(out.affected, 1)
  assert.equal(runs.length, 0)
  assert.equal(notifications.length, 0)
})

test('正式运行幂等:同一版本+期间只执行一次', async () => {
  const { service, notifications } = harness()
  const a = await service.run(1, 1, '2026-02')
  const b = await service.run(1, 1, '2026-02')
  assert.equal(a.executed, true)
  assert.equal(b.executed, false)
  assert.equal(b.reason, 'already_run')
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(notifications.length, 1)
})

test('跨账套规则返回404', async () => {
  const { service } = harness()
  await assert.rejects(() => service.run(2, 1, '2026-02'), NotFoundException)
})

test('执行历史按租户隔离', async () => {
  const { service } = harness()
  await service.run(1, 1, '2026-02')
  const history = await service.history(1, 1)
  assert.equal(history.length, 1)
  assert.equal(history[0].version, 2)
})
