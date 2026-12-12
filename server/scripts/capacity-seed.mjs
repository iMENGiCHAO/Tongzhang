/**
 * 容量验收数据生成器(仅限隔离测试库)。
 *
 * 目标:把凭证量放大到目标口径(默认 50 万张 / 12 个月,每张 2 条分录),
 * 用于测量报表、账簿、凭证列表在真实数据量下的查询延迟与导入耗时。
 *
 * 安全护栏:库名必须包含 test/capacity/tmp 之一,否则拒绝执行。
 *
 * 用法:
 *   DATABASE_URL=postgresql://user@127.0.0.1:5432/tongzhang_test_capacity?schema=public \
 *     node scripts/capacity-seed.mjs --vouchers 500000 --months 12
 *   DATABASE_URL=... node scripts/capacity-seed.mjs --clean
 */
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
function flag(name) {
  return args.includes(`--${name}`)
}

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('请设置 DATABASE_URL')
const parsed = new URL(databaseUrl)
const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
const host = parsed.hostname || '127.0.0.1'
const port = parsed.port || '5432'
const user = decodeURIComponent(parsed.username || process.env.PGUSER || '')

// 护栏:绝不允许在非测试库上放大数据
if (!/test|capacity|tmp|scratch/i.test(dbName)) {
  throw new Error(`拒绝执行:库名 ${dbName} 不像隔离测试库(需包含 test/capacity/tmp)`)
}

const totalVouchers = Number(arg('vouchers', '500000'))
const months = Number(arg('months', '12'))
const tenantId = Number(arg('tenant', '1'))
const cleanOnly = flag('clean')

if (!Number.isInteger(totalVouchers) || totalVouchers < 1) throw new Error('--vouchers 须为正整数')
if (!Number.isInteger(months) || months < 1 || months > 60) throw new Error('--months 须为 1-60 的整数')

function psql(sql, { quiet = true } = {}) {
  const psqlArgs = ['-v', 'ON_ERROR_STOP=1', '-h', host, '-p', port, '-d', dbName, '-X']
  if (user) psqlArgs.push('-U', user)
  if (quiet) psqlArgs.push('-q', '-t', '-A')
  return execFileSync('psql', psqlArgs, { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

const startedAt = Date.now()
console.log(`库=${dbName} 目标凭证=${totalVouchers} 月份数=${months} 账套=${tenantId}`)

// 1. 清空既有凭证(分录随外键级联删除),保留科目/期间/用户/期初余额
psql('BEGIN; DELETE FROM "Voucher"; COMMIT;')
if (cleanOnly) {
  const left = psql('SELECT count(*) FROM "Voucher";').trim()
  console.log(`已清空凭证,剩余 ${left} 张`)
  process.exit(0)
}

// 2. 取账套下的期间(按年月排序)与叶子科目
const periodRows = psql(
  `SELECT id, year, month FROM "Period" WHERE "tenantId"=${tenantId} ORDER BY year, month LIMIT ${months};`,
)
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [id, year, month] = line.split('|').map(Number)
    return { id, year, month }
  })
if (periodRows.length === 0) throw new Error('该账套没有任何期间,请先执行 seed')
if (periodRows.length < months) {
  console.warn(`警告:可用期间只有 ${periodRows.length} 个,少于请求的 ${months} 个月`)
}

const leafCount = Number(psql(`SELECT count(*) FROM "Subject" WHERE "tenantId"=${tenantId} AND "isLeaf"=true;`).trim())
if (leafCount < 2) throw new Error('叶子科目不足 2 个,无法生成借贷分录')
const creatorId = Number(psql(`SELECT id FROM "User" ORDER BY id LIMIT 1;`).trim())

const monthsUsed = periodRows.length
const perMonth = Math.ceil(totalVouchers / monthsUsed)
console.log(`期间 ${periodRows[0].year}-${periodRows[0].month} 起共 ${monthsUsed} 个月,每月约 ${perMonth} 张,叶子科目 ${leafCount} 个`)

const leafCte = `WITH leaf AS (SELECT id, row_number() OVER (ORDER BY id) - 1 AS i, count(*) OVER () AS n
  FROM "Subject" WHERE "tenantId"=${tenantId} AND "isLeaf"=true)`

let base = 0
let inserted = 0
for (let m = 0; m < monthsUsed; m += 1) {
  const remaining = totalVouchers - inserted
  const count = Math.min(perMonth, remaining)
  if (count <= 0) break
  const p = periodRows[m]
  const batchStart = Date.now()
  // 用 bigint 运算:凭证量放大后 (id * 7919) 会超出 int4 上限
  const amountExpr = `(((((${base}::bigint + k) * 7919) % 99000) + 100)::numeric(18,2))`
  const sql = [
    'BEGIN;',
    `INSERT INTO "Voucher" (id,"tenantId","periodId",word,no,date,status,"totalDebit","totalCredit","attachmentCount",memo,"sourceType","createdBy","createdAt","updatedAt")
     SELECT ${base} + k, ${tenantId}, ${p.id}, '记', k,
            make_date(${p.year}, ${p.month}, ((k - 1) % 28) + 1),
            2, amt, amt, 0, 'capacity voucher #' || (${base} + k), 0, ${creatorId}, now(), now()
     FROM generate_series(1, ${count}) AS k
     CROSS JOIN LATERAL (SELECT ${amountExpr} AS amt) s;`,
    `INSERT INTO "VoucherEntry" ("voucherId","lineNo",summary,"subjectId",debit,credit) ${leafCte},
     src AS (SELECT ${base} + k AS vid, ${amountExpr} AS amt FROM generate_series(1, ${count}) AS k)
     SELECT src.vid, 1, 'capacity line 1', ld.id, src.amt, 0
       FROM src JOIN leaf ld ON ld.i = (src.vid * 3) % ld.n
     UNION ALL
     SELECT src.vid, 2, 'capacity line 2', lc.id, 0, src.amt
       FROM src JOIN leaf lc ON lc.i = (src.vid * 7 + 1) % lc.n;`,
    'COMMIT;',
  ].join('\n')
  psql(sql)
  base += count
  inserted += count
  const secs = ((Date.now() - batchStart) / 1000).toFixed(1)
  console.log(`  ${p.year}-${String(p.month).padStart(2, '0')}: +${count} 张 (累计 ${inserted}), ${secs}s`)
}

// 关键:上面用显式 id 插入,序列不会自动前进。
// 不重置序列,后续任何正常写入(导入/新增凭证)都会撞主键唯一约束。
psql(`SELECT setval(pg_get_serial_sequence('"Voucher"','id'),
  (SELECT COALESCE(MAX(id),1) FROM "Voucher"), true);`)
psql(`SELECT setval(pg_get_serial_sequence('"VoucherEntry"','id'),
  (SELECT COALESCE(MAX(id),1) FROM "VoucherEntry"), true);`)

console.log('统计信息更新中(ANALYZE)...')
psql('ANALYZE "Voucher"; ANALYZE "VoucherEntry"; ANALYZE "Period";')

const counts = psql('SELECT (SELECT count(*) FROM "Voucher"), (SELECT count(*) FROM "VoucherEntry"), pg_size_pretty(pg_total_relation_size(\'"Voucher"\')), pg_size_pretty(pg_total_relation_size(\'"VoucherEntry"\'));').trim()
const [vCount, eCount, vSize, eSize] = counts.split('|')
console.log(`完成:凭证 ${vCount} 张、分录 ${eCount} 条、Voucher ${vSize}、VoucherEntry ${eSize}、总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)