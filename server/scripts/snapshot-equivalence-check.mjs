/**
 * 预聚合快照路径的真库对拍。
 *
 * 目标:证明「最近结账快照 + 窗口聚合」与「全量实时聚合」逐科目完全一致。
 * 做法:在真实测试库上,对同一组 endSeq,分别用两条路径算期末余额,逐科目比对。
 *
 * 用法:
 *   DATABASE_URL=postgresql://.../tongzhang_test_capacity?schema=public \
 *     node scripts/snapshot-equivalence-check.mjs
 *
 * 无 DATABASE_URL 时退出码 0 跳过(视为未覆盖)。
 */
import { PrismaClient } from '@prisma/client'

const url = process.env.DATABASE_URL
if (!url) {
  console.log('[skip] 未设置 DATABASE_URL,对拍未执行(此项视为未覆盖)')
  process.exit(0)
}

const prisma = new PrismaClient()
const TENANT = Number(process.env.CHECK_TENANT_ID || 1)

async function periodsUpTo(endSeq) {
  const rows = await prisma.period.findMany({
    where: { tenantId: TENANT },
    select: { id: true, year: true, month: true },
  })
  return rows.filter((p) => p.year * 12 + p.month <= endSeq).sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month))
}

/** 全量实时聚合:截至 endSeq 的所有已记账分录 */
async function liveAggregate(ids) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT e."subjectId" AS sid, COALESCE(SUM(e.debit),0) AS d, COALESCE(SUM(e.credit),0) AS c
     FROM "VoucherEntry" e JOIN "Voucher" v ON v.id=e."voucherId"
     WHERE v."tenantId"=$1 AND v.status=2 AND v."periodId"=ANY($2::int[])
     GROUP BY e."subjectId"`,
    TENANT, ids,
  )
  const m = new Map()
  for (const r of rows) m.set(Number(r.sid), { d: Number(r.d), c: Number(r.c) })
  return m
}

/** 物化某期间为快照(模拟结账) */
async function materialize(periodId, ids) {
  const aggs = await liveAggregate(ids)
  await prisma.$transaction(async (tx) => {
    await tx.periodBalance.deleteMany({ where: { tenantId: TENANT, periodId } })
    if (aggs.size === 0) return
    await tx.periodBalance.createMany({
      data: [...aggs.entries()].map(([sid, v]) => ({
        tenantId: TENANT, periodId, subjectId: sid,
        debit: v.d.toFixed(2), credit: v.c.toFixed(2),
      })),
    })
  })
  return aggs.size
}

/** 快照路径:最近快照 + 其后期间窗口 */
async function snapshotAggregate(allPeriods, endSeq) {
  const upTo = allPeriods.filter((p) => p.year * 12 + p.month <= endSeq)
  const idsUpTo = upTo.map((p) => p.id)
  const snap = await prisma.periodBalance.findFirst({
    where: { tenantId: TENANT, periodId: { in: idsUpTo } },
    orderBy: { periodId: 'desc' },
    select: { periodId: true },
  })
  const snapshotPeriodId = snap?.periodId ?? null
  const snapshotSeq = snapshotPeriodId ? (() => { const p = upTo.find((x) => x.id === snapshotPeriodId); return p.year * 12 + p.month })() : null
  const windowIds = snapshotSeq === null ? idsUpTo : upTo.filter((p) => p.year * 12 + p.month > snapshotSeq).map((p) => p.id)
  const m = new Map()
  if (windowIds.length > 0) {
    const win = await liveAggregate(windowIds)
    for (const [sid, v] of win) m.set(sid, { d: v.d, c: v.c })
  }
  if (snapshotPeriodId !== null) {
    const base = await prisma.periodBalance.findMany({ where: { tenantId: TENANT, periodId: snapshotPeriodId } })
    for (const r of base) {
      const sid = Number(r.subjectId)
      const cur = m.get(sid)
      m.set(sid, { d: (cur?.d ?? 0) + Number(r.debit), c: (cur?.c ?? 0) + Number(r.credit) })
    }
  }
  return { map: m, snapshotPeriodId, windowCount: windowIds.length }
}

const periods = await prisma.period.findMany({ where: { tenantId: TENANT }, select: { id: true, year: true, month: true } })
if (!periods.length) { console.log('[skip] 该账套无期间'); await prisma.$disconnect(); process.exit(0) }
const maxSeq = Math.max(...periods.map((p) => p.year * 12 + p.month))

// 场景:先物化第 6 期,验证 endSeq=12 时快照+窗口 == 全量
const midSeq = 2026 * 12 + 6
const midPeriod = periods.find((p) => p.year * 12 + p.month === midSeq)
if (!midPeriod) { console.log('[skip] 找不到 2026-06 期间'); await prisma.$disconnect(); process.exit(0) }

const idsUpToMid = (await periodsUpTo(midSeq)).map((p) => p.id)
const wrote = await materialize(midPeriod.id, idsUpToMid)
console.log(`已物化期间 ${midPeriod.id}(2026-06):${wrote} 个科目`)

// 边界场景:跨年(endSeq 落在次年)、快照期恰为 endSeq、快照期之前无数据
const years = [...new Set(periods.map((p) => p.year))].sort()
const crossYearSeq = years.length > 1 ? (years[1] * 12 + 3) : maxSeq
let failed = 0
for (const endSeq of [midSeq, crossYearSeq, maxSeq]) {
  const idsUpTo = (await periodsUpTo(endSeq)).map((p) => p.id)
  const live = await liveAggregate(idsUpTo)
  const snap = await snapshotAggregate(periods, endSeq)
  const diffs = []
  for (const sid of new Set([...live.keys(), ...snap.map.keys()])) {
    const a = live.get(sid) ?? { d: 0, c: 0 }
    const b = snap.map.get(sid) ?? { d: 0, c: 0 }
    if (Math.abs(a.d - b.d) > 0.005) diffs.push(`sid ${sid} debit live=${a.d} snap=${b.d}`)
    if (Math.abs(a.c - b.c) > 0.005) diffs.push(`sid ${sid} credit live=${a.c} snap=${b.c}`)
  }
  const label = `endSeq=${endSeq} 快照期=${snap.snapshotPeriodId ?? '无'} 窗口期间数=${snap.windowCount}`
  if (diffs.length) {
    failed += 1
    console.log(`[FAIL] ${label}: ${diffs.length} 处差异`)
    diffs.slice(0, 5).forEach((d) => console.log('   ' + d))
  } else {
    console.log(`[OK]   ${label}: ${live.size} 个科目逐项一致`)
  }
}

// 清理本次对拍写入的快照
await prisma.periodBalance.deleteMany({ where: { tenantId: TENANT } })
await prisma.$disconnect()
if (failed) { console.error(`${failed} 个场景不一致`); process.exit(1) }
console.log('快照路径与全量实时聚合等价')