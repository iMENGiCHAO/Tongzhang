import test from 'node:test'
import assert from 'node:assert/strict'
import { isDeepLinkAllowed, filterRecipients, ENTITY_PERMISSION } from './notification-rules'

test('深链白名单只接受站内已知路由', () => {
  assert.equal(isDeepLinkAllowed('/vouchers'), true)
  assert.equal(isDeepLinkAllowed('/vouchers/12/edit?from=notify'), true)
  assert.equal(isDeepLinkAllowed('/expense/approve'), true)
  assert.equal(isDeepLinkAllowed('/reports/income'), true)
  assert.equal(isDeepLinkAllowed('javascript:alert(1)'), false)
  assert.equal(isDeepLinkAllowed('https://evil.example.com'), false)
  assert.equal(isDeepLinkAllowed('//evil.example.com'), false)
  assert.equal(isDeepLinkAllowed('/system/backup-hidden'), false)
  assert.equal(isDeepLinkAllowed('/vouchers/../system/backup-hidden'), false)
  assert.equal(isDeepLinkAllowed('/vouchers/..//evil.example.com'), false)
})

test('实体类型必须映射到精确权限码', () => {
  assert.equal(ENTITY_PERMISSION['voucher'], 'voucher:audit')
  assert.equal(ENTITY_PERMISSION['expense_claim'], 'expense:approve')
  assert.equal(ENTITY_PERMISSION['arap_bill'], 'arap:manage')
  assert.equal(ENTITY_PERMISSION['statement_line'], 'fund:manage')
  assert.equal(ENTITY_PERMISSION['unknown_entity'], undefined)
})

test('收件人按 entityType 权限精确过滤,无权限不发', () => {
  const candidates = [
    { userId: 1, perms: ['voucher:audit', 'voucher:create'] },
    { userId: 2, perms: ['voucher:create'] },
    { userId: 3, perms: ['expense:approve'] },
  ]
  const out = filterRecipients(candidates, 'voucher')
  assert.deepEqual(out.map((r) => r.userId), [1])
})

test('未知 entityType 不给任何人发通知,避免误发', () => {
  const out = filterRecipients([{ userId: 1, perms: ['*'] }], 'mystery')
  assert.deepEqual(out, [])
})
