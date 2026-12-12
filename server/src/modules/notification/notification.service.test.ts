import test from 'node:test'
import assert from 'node:assert/strict'
import { NotFoundException } from '@nestjs/common'
import { NotificationService } from './notification.service'

function harness() {
  const rows = [
    { id: 1, tenantId: 1, userId: 7, type: 'voucher_pending', title: '待审核凭证', body: '请审核', deepLink: '/vouchers', readAt: null, createdAt: new Date('2026-12-08T09:00:00Z') },
    { id: 2, tenantId: 1, userId: 8, type: 'claim_need_doc', title: '补发票', body: '缺发票', deepLink: '/expense/mine', readAt: null, createdAt: new Date('2026-12-08T10:00:00Z') },
    { id: 3, tenantId: 2, userId: 7, type: 'arap_overdue', title: '他账套逾期', body: 'x', deepLink: '/arap', readAt: null, createdAt: new Date('2026-12-08T11:00:00Z') },
  ]
  const writes: any[] = []
  const prisma: any = {
    notification: {
      findMany: async ({ where }: any) => rows.filter((r) => (where.tenantId === undefined || r.tenantId === where.tenantId) && (where.userId === undefined || r.userId === where.userId) && (where.readAt === null ? r.readAt === null : true)).map((r) => ({ ...r })),
      count: async ({ where }: any) => rows.filter((r) => r.tenantId === where.tenantId && r.userId === where.userId && r.readAt === null).length,
      findFirst: async ({ where }: any) => rows.find((r) => r.id === where.id && r.tenantId === where.tenantId && r.userId === where.userId) || null,
      update: async ({ where, data }: any) => { writes.push({ where, data }); const row = rows.find((x) => x.id === where.id)!; row.readAt = data.readAt; return { ...row } },
      updateMany: async ({ where, data }: any) => {
        const row = rows.find((x) => x.id === where.id && x.tenantId === where.tenantId && x.userId === where.userId && x.readAt === null)
        if (!row) return { count: 0 }
        writes.push({ where, data })
        row.readAt = data.readAt
        return { count: 1 }
      },
    },
  }
  return { service: new NotificationService(prisma), rows, writes }
}

test('列表按 tenantId + userId 双重隔离', async () => {
  const { service } = harness()
  const list = await service.list(1, 7, false)
  assert.deepEqual(list.map((r) => r.id), [1])
})

test('未读计数与列表一致', async () => {
  const { service } = harness()
  assert.equal((await service.unreadCount(1, 7)).count, 1)
  assert.equal((await service.list(1, 7, true)).length, 1)
})

test('标记他人账套通知为已读返回404', async () => {
  const { service } = harness()
  await assert.rejects(() => service.markRead(1, 7, 2), NotFoundException)
  await assert.rejects(() => service.markRead(1, 7, 3), NotFoundException)
})

test('标记已读幂等:已读通知不再写库', async () => {
  const { service, rows, writes } = harness()
  rows[0].readAt = new Date('2026-12-08T09:30:00Z')
  const result = await service.markRead(1, 7, 1)
  assert.equal(result.readAt, rows[0].readAt)
  assert.equal(writes.length, 0)
})

test('标记本人未读通知为已读会写库', async () => {
  const { service, writes } = harness()
  await service.markRead(1, 7, 1)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].where.id, 1)
})
