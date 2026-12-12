import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * C1 回归:批量导入不得绕过业务规则。
 *
 * 依赖:importBatch 曾把校验重写成一套平行实现,只覆盖 partner/department,
 * 漏了「停用科目」「项目辅助核算必填」,并把 projectId/settleType/settleNo 丢弃。
 * 后果:已停用科目仍可导入记账 —— 绕过手工录单的同一套规则,破坏账套一致性。
 *
 * 守护方式:同一组规则用例分别喂给两个入口(手工 create / 批量 importBatch),
 * 两者的「接受 / 拒绝」判定必须逐条一致。
 */

const LEAF_OK = { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} }
const LEAF_OTHER = { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} }
const LEAF_DISABLED = { id: 3, code: '1003', name: '已停用账户', isLeaf: true, status: 0, category: 1, direction: 'D', assist: {} }
const LEAF_PROJECT = { id: 4, code: '1601', name: '固定资产', isLeaf: true, status: 1, category: 2, direction: 'D', assist: { project: true } }

function makeService(subjects: any[]) {
  const created: any[] = []
  const tx = {
    $queryRawUnsafe: async () => [{ locked: true }],
    $executeRawUnsafe: async () => 1,
    voucher: {
      aggregate: async () => ({ _max: { no: created.length } }),
      create: async ({ data }: any) => {
        created.push(data)
        return { id: created.length, no: data.no }
      },
    },
    voucherEntry: { createMany: async ({ data }: any) => ({ count: data.length }) },
  }
  const prisma = {
    $transaction: async (fn: any) => fn(tx),
    period: {
      findMany: async () => [{ id: 1, year: 2026, month: 3, status: 1 }],
      findUnique: async () => ({ id: 1, year: 2026, month: 3, status: 1 }),
    },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const balance = { subjectsOf: async () => subjects }
  return { svc: new VoucherService(prisma as any, balance as any), created }
}

/** 用手工录入入口判定:拒绝返回 true */
async function manualRejects(subjects: any[], entries: any[]) {
  const { svc } = makeService(subjects)
  try {
    await svc.create(1, 1, { date: '2026-03-05', entries })
    return false
  } catch {
    return true
  }
}

/** 用批量导入入口判定:该行被拒绝返回 true */
async function importRejects(subjects: any[], rows: any[]) {
  const { svc } = makeService(subjects)
  const full = rows.map((r, i) => ({
    rowNo: i + 2,
    date: '2026-03-05',
    summary: r.summary ?? '导入',
    subjectCode: r.subjectCode,
    debit: r.debit ?? 0,
    credit: r.credit ?? 0,
    partnerName: r.partnerName ?? '',
    deptName: r.deptName ?? '',
  }))
  const res = await svc.importBatch(1, 1, full)
  return res.success === 0
}

const BALANCED = [
  { subjectCode: '1001', debit: 100, credit: 0 },
  { subjectCode: '100201', debit: 0, credit: 100 },
]

test('批量导入:停用科目必须被拒绝(与手工录入一致)', async () => {
  const subjects = [LEAF_OK, LEAF_OTHER, LEAF_DISABLED]
  const rows = [
    { subjectCode: '1003', debit: 100, credit: 0 },
    { subjectCode: '100201', debit: 0, credit: 100 },
  ]
  // 手工入口:停用科目应拒绝
  const manual = await manualRejects(subjects, [
    { summary: '借', subjectId: 3, debit: 100, credit: 0 },
    { summary: '贷', subjectId: 2, debit: 0, credit: 100 },
  ])
  assert.equal(manual, true, '手工录入必须拒绝停用科目')

  const viaImport = await importRejects(subjects, rows)
  assert.equal(viaImport, true, '批量导入必须同样拒绝停用科目,不能成为绕过规则的写入通道')
})

test('批量导入:项目辅助核算必填校验不得丢失', async () => {
  const subjects = [LEAF_PROJECT, LEAF_OTHER]
  const rows = [
    { subjectCode: '1601', debit: 100, credit: 0 },
    { subjectCode: '100201', debit: 0, credit: 100 },
  ]
  const viaImport = await importRejects(subjects, rows)
  assert.equal(viaImport, true, '1601 需要项目辅助核算,导入必须拒绝缺项目的行')
})

test('批量导入与手工录入的判定必须逐条一致(12 条规则)', async () => {
  const subjects = [LEAF_OK, LEAF_OTHER, LEAF_DISABLED, LEAF_PROJECT]
  // [名称, 手工 entries, 导入 rows]
  const cases: Array<[string, any[], any[]]> = [
    ['正常平衡', [{ subjectId: 1, debit: 100, credit: 0 }, { subjectId: 2, debit: 0, credit: 100 }], BALANCED],
    ['科目不存在', [{ subjectId: 999, debit: 100, credit: 0 }, { subjectId: 2, debit: 0, credit: 100 }], [{ subjectCode: '9999', debit: 100, credit: 0 }, { subjectCode: '100201', debit: 0, credit: 100 }]],
    ['停用科目', [{ subjectId: 3, debit: 100, credit: 0 }, { subjectId: 2, debit: 0, credit: 100 }], [{ subjectCode: '1003', debit: 100, credit: 0 }, { subjectCode: '100201', debit: 0, credit: 100 }]],
    ['项目必填', [{ subjectId: 4, debit: 100, credit: 0 }, { subjectId: 2, debit: 0, credit: 100 }], [{ subjectCode: '1601', debit: 100, credit: 0 }, { subjectCode: '100201', debit: 0, credit: 100 }]],
    ['借贷不平衡', [{ subjectId: 1, debit: 100, credit: 0 }, { subjectId: 2, debit: 0, credit: 50 }], [{ subjectCode: '1001', debit: 100, credit: 0 }, { subjectCode: '100201', debit: 0, credit: 50 }]],
    ['金额为零', [{ subjectId: 1, debit: 0, credit: 0 }, { subjectId: 2, debit: 0, credit: 0 }], [{ subjectCode: '1001', debit: 0, credit: 0 }, { subjectCode: '100201', debit: 0, credit: 0 }]],
    ['借贷互斥', [{ subjectId: 1, debit: 100, credit: 100 }, { subjectId: 2, debit: 0, credit: 100 }], [{ subjectCode: '1001', debit: 100, credit: 100 }, { subjectCode: '100201', debit: 0, credit: 100 }]],
    ['负数金额', [{ subjectId: 1, debit: -100, credit: 0 }, { subjectId: 2, debit: 0, credit: -100 }], [{ subjectCode: '1001', debit: -100, credit: 0 }, { subjectCode: '100201', debit: 0, credit: -100 }]],
    ['单条分录', [{ subjectId: 1, debit: 100, credit: 0 }], [{ subjectCode: '1001', debit: 100, credit: 0 }]],
  ]
  const mismatches: string[] = []
  for (const [name, manualEntries, importRows] of cases) {
    const manualRejected = await manualRejects(subjects, manualEntries)
    const importRejected = await importRejects(subjects, importRows)
    if (manualRejected !== importRejected) {
      mismatches.push(`${name}: 手工${manualRejected ? '拒绝' : '接受'} vs 导入${importRejected ? '拒绝' : '接受'}`)
    }
  }
  assert.deepEqual(mismatches, [], `两个入口判定不一致:\n${mismatches.join('\n')}`)
})