import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 辅助核算账套边界回归:
 * 分录只校验「有没有填往来单位/部门/项目」,未校验归属账套,
 * 允许把 A 账套的 partnerId 写进 B 账套凭证,造成跨账套引用。
 */

function makeService(ownedPartnerId: number, ownedDeptId: number, ownedProjectId: number) {
  const owned = (ownedId: number) => {
    return async ({ where }: any) => {
      return where.tenantId === 1 && where.id.in.includes(ownedId) ? [{ id: ownedId }] : []
    }
  }
  const prisma = {
    partner: { findMany: owned(ownedPartnerId) },
    department: { findMany: owned(ownedDeptId) },
    project: { findMany: owned(ownedProjectId) },
  }
  const balance = {
    subjectsOf: async () => [
      { id: 1, code: '1122', name: '应收账款', isLeaf: true, status: 1, assist: { partner: true } },
      { id: 2, code: '6602', name: '管理费用', isLeaf: true, status: 1, assist: { department: true } },
      { id: 3, code: '1601', name: '固定资产', isLeaf: true, status: 1, assist: { project: true } },
    ],
  }
  return new VoucherService(prisma as any, balance as any)
}

test('辅助核算:他账套的往来单位必须被拒绝', async () => {
  const svc = makeService(10, 20, 30)
  await assert.rejects(
    () => svc.validateAndNormalize(1, {
      date: '2026-02-10',
      entries: [
        { summary: '借', subjectId: 1, debit: 100, credit: 0, partnerId: 999 },
        { summary: '贷', subjectId: 2, debit: 0, credit: 100, departmentId: 20 },
      ],
    }),
    /往来单位/, 
    '不属于本账套的往来单位不得写入凭证',
  )
})

test('辅助核算:本账套的往来单位可正常写入', async () => {
  const svc = makeService(10, 20, 30)
  const out = await svc.validateAndNormalize(1, {
    date: '2026-02-10',
    entries: [
      { summary: '借', subjectId: 1, debit: 100, credit: 0, partnerId: 10 },
      { summary: '贷', subjectId: 2, debit: 0, credit: 100, departmentId: 20 },
    ],
  })
  assert.equal(out.entries[0].partnerId, 10)
})

test('辅助核算:他账套的部门必须被拒绝', async () => {
  const svc = makeService(10, 20, 30)
  await assert.rejects(
    () => svc.validateAndNormalize(1, {
      date: '2026-02-10',
      entries: [
        { summary: '借', subjectId: 2, debit: 100, credit: 0, departmentId: 777 },
        { summary: '贷', subjectId: 1, debit: 0, credit: 100, partnerId: 10 },
      ],
    }),
    /部门/,
  )
})

test('辅助核算:他账套的项目必须被拒绝', async () => {
  const svc = makeService(10, 20, 30)
  await assert.rejects(
    () => svc.validateAndNormalize(1, {
      date: '2026-02-10',
      entries: [
        { summary: '借', subjectId: 3, debit: 100, credit: 0, projectId: 888 },
        { summary: '贷', subjectId: 1, debit: 0, credit: 100, partnerId: 10 },
      ],
    }),
    /项目/,
  )
})
