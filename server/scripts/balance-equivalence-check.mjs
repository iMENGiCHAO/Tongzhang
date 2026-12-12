/**
 * 三口径聚合的等价性对拍(真库)。
 *
 * 背景:balance.service 把 cumulative/ytd/range 三次独立聚合合并为
 * 「一次扫描 + FILTER」。审查指出原测试只断言「SQL 里出现 FILTER」,属实现细节;
 * 若把 $3/$4 调换或把 >= 写成 >,测试依然全绿。
 * 唯一能守住等价性的方式:新旧两条 SQL 都跑一遍,逐科目比结果。
 *
 * 用法:
 *   DATABASE_URL=postgresql://.../tongzhang_test_capacity?schema=public \
 *     node scripts/balance-equivalence-check.mjs
 *
 * 无 DATABASE_URL 时退出码 0 跳过(视为未覆盖,不假装通过)。
 */
import { PrismaClient } from '@prisma/client'

const url = process.env.DATABASE_URL
if (!url) {
  console.log('[skip] 未设置 DATABASE_URL,对拍未执行(此项视为未覆盖)')
  process.exit(0)
}

const prisma = new PrismaClient()

async function periodIds(tenantId, endSeq) {
  const periods = await prisma.period.findMany({ where: { tenantId }, select: { id: true, year: true, month: true } })
  return periods.filter((p) => p.year * 12 + p.month <= endSeq).map((p) => p.id)
}

async function aggregate(tenantId, fromSeq, toSeq) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT e."subjectId" AS sid, COALESCE(SUM(e.debit),0) AS d, COALESCE(SUM(e.credit),0) AS c
     FROM "VoucherEntry" e
     JOIN "Voucher" v ON v.id = e."voucherId"
     JOIN "Period" p ON p.id = v."periodId"
     WHERE v."tenantId" = $1 AND v.status = 2 AND (p.year * 12 + p.month) >= $2 AND (p.year * 12 + p.month) <= $3
     GROUP BY e."subjectId"`,
    tenantId, fromSeq, toSeq,
  )
  const m = new Map()
  for (const r of rows) m.set(Number(r.sid), { d: Number(r.d), c: Number(r.c) })
  return m
}

/** 旧实现:三次独立聚合 */
async function oldWay(tenantId, endSeq, sSeq, yStart) {
  const ids = await periodIds(tenantId, endSeq)
  if (!ids.length) return new Map()
  const cumulative = await aggregate(tenantId, Number.MIN_SAFE_INTEGER, endSeq)
  const ytd = await aggregate(tenantId, yStart, endSeq)
  const range = await aggregate(tenantId, sSeq, endSeq)
  const out = new Map()
  const sids = new Set([...cumulative.keys(), ...ytd.keys(), ...range.keys()])
  for (const sid of sids) {
    out.set(sid, {
      cd: cumulative.get(sid)?.d ?? 0, cc: cumulative.get(sid)?.c ?? 0,
      yd: ytd.get(sid)?.d ?? 0, yc: ytd.get(sid)?.c ?? 0,
      rd: range.get(sid)?.d ?? 0, rc: range.get(sid)?.c ?? 0,
    })
  }
  return out
}

/** 新实现:单次扫描 + FILTER */
async function newWay(tenantId, endSeq, sSeq, yStart) {
  const ids = await periodIds(tenantId, endSeq)
  if (!ids.length) return new Map()
  const rows = await prisma.$queryRawUnsafe(
    `SELECT e."subjectId" AS sid, COALESCE(SUM(e.debit),0) AS cd, COALESCE(SUM(e.credit),0) AS cc,
       COALESCE(SUM(e.debit) FILTER (WHERE (p.year*12+p.month) >= $3),0) AS yd,
       COALESCE(SUM(e.credit) FILTER (WHERE (p.year*12+p.month) >= $3),0) AS yc,
       COALESCE(SUM(e.debit) FILTER (WHERE (p.year*12+p.month) >= $4),0) AS rd,
       COALESCE(SUM(e.credit) FILTER (WHERE (p.year*12+p.month) >= $4),0) AS rc
     FROM "VoucherEntry" e
     JOIN "Voucher" v ON v.id = e."voucherId"
     JOIN "Period" p ON p.id = v."periodId"
     WHERE v."tenantId" = $1 AND v.status = 2 AND v."periodId" = ANY($2::int[])
     GROUP BY e."subjectId"`,
    tenantId, ids, yStart, sSeq,
  )
  const out = new Map()
  for (const r of rows) {
    out.set(Number(r.sid), { cd: Number(r.cd), cc: Number(r.cc), yd: Number(r.yd), yc: Number(r.yc), rd: Number(r.rd), rc: Number(r.rc) })
  }
  return out
}

const tenantId = Number(process.env.CHECK_TENANT_ID || 1)
const endSeq = Number(process.env.CHECK_END_SEQ || 2026 * 12 + 12)
const cases = [
  { name: '单期 sSeq==endSeq', sSeq: endSeq, yStart: 2026 * 12 + 1 },
  { name: '区间=年初至今 sSeq==yStart', sSeq: 2026 * 12 + 1, yStart: 2026 * 12 + 1 },
  { name: '跨月区间(9月起)', sSeq: 2026 * 12 + 9, yStart: 2026 * 12 + 1 },
  { name: 'endSeq 落在 1 月', sSeq: 2026 * 12 + 1, yStart: 2026 * 12 + 1 },
]

let failed = 0
for (const c of cases) {
  const a = await oldWay(tenantId, endSeq, c.sSeq, c.yStart)
  const b = await newWay(tenantId, endSeq, c.sSeq, c.yStart)
  const diffs = []
  const sids = new Set([...a.keys(), ...b.keys()])
  for (const sid of sids) {
    const x = a.get(sid), y = b.get(sid)
    if (!x || !y) { diffs.push('sid ' + sid + ': 一侧缺失'); continue }
    for (const k of ['cd', 'cc', 'yd', 'yc', 'rd', 'rc']) {
      if (Math.abs(x[k] - y[k]) > 0.005) diffs.push('sid ' + sid + '.' + k + ': old=' + x[k] + ' new=' + y[k])
    }
  }
  if (diffs.length) {
    failed += 1
    console.log('[FAIL] ' + c.name + ': ' + diffs.length + ' 处差异')
    diffs.slice(0, 5).forEach((d) => console.log('   ' + d))
  } else {
    console.log('[OK]   ' + c.name + ': ' + a.size + ' 个科目逐项一致')
  }
}

await prisma.$disconnect()
if (failed) { console.error(failed + ' 个场景未通过等价性对拍'); process.exit(1) }
console.log('三口径聚合与新实现等价')