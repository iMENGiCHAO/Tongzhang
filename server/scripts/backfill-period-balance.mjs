/**
 * 回填期间余额快照(存量账套升级用)。
 *
 * 背景:上线本功能前已结账的期间没有 PeriodBalance 行。
 * 报表读取在找不到快照时会正确退回全量实时聚合(不会算错),
 * 但享受不到提速。本脚本为这些历史已结账期间补写快照。
 *
 * 安全性:只对 status=2(已结账)的期间物化 —— 未结账期间的数据仍会变,
 * 不能物化(否则会冻结错误数字)。
 *
 * 幂等:物化是「先删后写」,重复执行结果一致。
 *
 * 用法:
 *   DATABASE_URL=... node scripts/backfill-period-balance.mjs [--dry-run]
 */
import { PrismaClient } from '@prisma/client'

const url = process.env.DATABASE_URL
if (!url) { console.error('请设置 DATABASE_URL'); process.exit(1) }
const dryRun = process.argv.includes('--dry-run')

const prisma = new PrismaClient()

const tenants = await prisma.tenant.findMany({ select: { id: true, name: true } })
let totalPeriods = 0
let totalRows = 0

for (const t of tenants) {
  const periods = await prisma.period.findMany({
    where: { tenantId: t.id },
    select: { id: true, year: true, month: true, status: true },
    orderBy: [{ year: 'asc' }, { month: 'asc' }],
  })
  const seqOf = (p) => p.year * 12 + p.month
  // 只处理已结账期间:未结账期间数据仍会变,物化会冻结错误数字
  const closed = periods.filter((p) => p.status === 2)
  if (closed.length === 0) continue

  // 已有快照的期间跳过(除非要重算)
  const existing = new Set(
    (await prisma.periodBalance.findMany({
      where: { tenantId: t.id },
      select: { periodId: true },
      distinct: ['periodId'],
    })).map((r) => r.periodId),
  )
  const todo = closed.filter((p) => !existing.has(p.id))
  if (todo.length === 0) {
    console.log(`[跳过] ${t.name}:${closed.length} 个已结账期间均已有快照`)
    continue
  }
  console.log(`[账套 ${t.id}] ${t.name}:需回填 ${todo.length} 个已结账期间`)

  for (const p of todo) {
    const idsUpTo = periods.filter((x) => seqOf(x) <= seqOf(p)).map((x) => x.id)
    const aggs = await prisma.$queryRawUnsafe(
      `SELECT e."subjectId" AS sid, COALESCE(SUM(e.debit),0) AS d, COALESCE(SUM(e.credit),0) AS c
       FROM "VoucherEntry" e JOIN "Voucher" v ON v.id=e."voucherId"
       WHERE v."tenantId"=$1 AND v.status=2 AND v."periodId"=ANY($2::int[])
       GROUP BY e."subjectId"`,
      t.id, idsUpTo,
    )
    const label = `${p.year}-${String(p.month).padStart(2, '0')}`
    if (dryRun) {
      console.log(`  [dry-run] ${label}:将写入 ${aggs.length} 行`)
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.periodBalance.deleteMany({ where: { tenantId: t.id, periodId: p.id } })
        if (aggs.length) {
          await tx.periodBalance.createMany({
            data: aggs.map((a) => ({
              tenantId: t.id, periodId: p.id, subjectId: Number(a.sid),
              debit: Number(a.d).toFixed(2), credit: Number(a.c).toFixed(2),
            })),
          })
        }
      })
      console.log(`  ${label}:写入 ${aggs.length} 行`)
    }
    totalPeriods += 1
    totalRows += aggs.length
  }
}

await prisma.$disconnect()
console.log(`${dryRun ? '[dry-run] 预计' : '完成:'} ${totalPeriods} 个期间、${totalRows} 行`)
if (dryRun) console.log('去掉 --dry-run 才会真正写入')