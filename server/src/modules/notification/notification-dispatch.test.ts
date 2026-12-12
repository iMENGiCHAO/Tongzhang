import test from 'node:test'
import assert from 'node:assert/strict'
import { NotificationService } from './notification.service'

function harness() {
  const created: any[] = []
  const prisma: any = {
    user: { findMany: async ({ where }: any) => where?.tenantId === 1 ? [{ id: 7, perms: ['voucher:audit'] }, { id: 8, perms: ['voucher:create'] }] : [] },
    notification: {
      createMany: async ({ data }: any) => { created.push(...data); return { count: data.length } },
      create: async ({ data }: any) => { created.push(data); return data },
      findMany: async () => created,
    },
  }
  return { service: new NotificationService(prisma), created }
}

test('派发通知按实体权限过滤收件人,并记录租户与深链', async () => {
  const { service, created } = harness()
  const out = await service.dispatch({
    tenantId: 1, type: 'voucher_pending', title: '待审核凭证', body: '请审核',
    deepLink: '/vouchers', entityType: 'voucher', entityId: 12,
    candidates: [{ userId: 7, perms: ['voucher:audit'] }, { userId: 8, perms: ['voucher:create'] }],
  })
  assert.equal(out.created, 1)
  assert.equal(created.length, 1)
  assert.equal(created[0].userId, 7)
  assert.equal(created[0].tenantId, 1)
  assert.equal(created[0].deepLink, '/vouchers')
})

test('派发通知拒绝非法深链,不写库', async () => {
  const { service, created } = harness()
  await assert.rejects(() => service.dispatch({
    tenantId: 1, type: 'voucher_pending', title: 'x', body: 'x',
    deepLink: 'https://evil.example.com', entityType: 'voucher', entityId: 12,
    candidates: [{ userId: 7, perms: ['voucher:audit'] }],
  }), /深链/)
  assert.equal(created.length, 0)
})

test('未知实体类型不派发给任何人', async () => {
  const { service, created } = harness()
  const out = await service.dispatch({
    tenantId: 1, type: 'unknown', title: 'x', body: 'x', deepLink: '/dashboard',
    entityType: 'mystery', entityId: 1,
    candidates: [{ userId: 7, perms: ['voucher:audit'] }],
  })
  assert.equal(out.created, 0)
  assert.equal(created.length, 0)
})
