/**
 * 容量验收压测(与 load-smoke 的区别:load-smoke 是演示库小规模冒烟,
 * 本脚本要求先由 capacity-seed.mjs 灌入目标量级数据,再测量真实延迟)。
 *
 * 用法:
 *   LOAD_BASE_URL=http://127.0.0.1:3100/api/v1 LOAD_USERNAME=admin LOAD_PASSWORD=Admin@123 \
 *     node scripts/capacity-bench.mjs
 *
 * 输出的数字只对当前数据量与本机硬件成立,不构成生产容量承诺。
 */
const base = (process.env.LOAD_BASE_URL || 'http://127.0.0.1:3100/api/v1').replace(/\/$/, '')
const username = process.env.LOAD_USERNAME
const password = process.env.LOAD_PASSWORD
const concurrency = Number(process.env.LOAD_CONCURRENCY || 20)
const iterations = Number(process.env.LOAD_ITERATIONS || 5)
const p95LimitMs = Number(process.env.LOAD_P95_LIMIT_MS || 2000)
const periodId = process.env.LOAD_PERIOD_ID || ''
if (!username || !password) throw new Error('请设置 LOAD_USERNAME / LOAD_PASSWORD(仅使用测试账号)')

const loginRes = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username, password }),
  signal: AbortSignal.timeout(15000),
})
const login = await loginRes.json()
if (!loginRes.ok || !login.data?.accessToken) throw new Error(`测试账号登录失败:HTTP ${loginRes.status}`)
const headers = { Authorization: `Bearer ${login.data.accessToken}` }

// 场景取自真实页面路径:凭证列表首页/深翻页、总账、明细账、看板、两张报表、导出
const scenarios = [
  { name: '凭证列表-首页', path: '/vouchers?page=1&pageSize=20' },
  { name: '凭证列表-深翻页', path: '/vouchers?page=25000&pageSize=20' },
  { name: '凭证列表-按月过滤', path: `/vouchers?page=1&pageSize=20${periodId ? `&periodId=${periodId}` : ''}` },
  { name: '凭证列表-关键字', path: '/vouchers?page=1&pageSize=20&keyword=capacity' },
  { name: '看板汇总', path: '/dashboard/summary' },
  { name: '科目余额表', path: '/reports/balance-summary?year=2026&month=12' },
  { name: '资产负债表', path: '/reports/balance-sheet' },
  { name: '利润表', path: '/reports/income' },
  { name: '利润表-年累计', path: '/reports/income?fromMonth=1' },
  { name: '明细账', path: '/reports/detail-ledger/1?year=2026&fromMonth=1&toMonth=12' },
  { name: '期间列表', path: '/periods' },
]

function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0
}
async function timedGet(path) {
  const started = performance.now()
  try {
    const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(60000) })
    const body = await res.arrayBuffer()
    return { ms: performance.now() - started, status: res.status, bytes: body.byteLength, error: res.ok ? null : `HTTP ${res.status}` }
  } catch (error) {
    return { ms: performance.now() - started, status: 0, bytes: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

const report = []
let failed = false
for (const s of scenarios) {
  // 预热:让连接池与 PG 计划缓存就位,避免首个请求的冷启动污染分位数
  for (let i = 0; i < 3; i += 1) await timedGet(s.path)
  const results = []
  async function worker() {
    for (let i = 0; i < iterations; i += 1) results.push(await timedGet(s.path))
  }
  const started = performance.now()
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const wallMs = performance.now() - started
  const durations = results.map((r) => r.ms).sort((a, b) => a - b)
  const errors = results.filter((r) => r.error)
  const row = {
    scenario: s.name,
    path: s.path,
    concurrency,
    requests: results.length,
    wallMs: Math.round(wallMs),
    qps: Math.round((results.length / wallMs) * 1000),
    meanMs: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
    p50Ms: Math.round(percentile(durations, 0.5)),
    p95Ms: Math.round(percentile(durations, 0.95)),
    p99Ms: Math.round(percentile(durations, 0.99)),
    maxMs: Math.round(durations.at(-1) || 0),
    avgKB: Math.round(results.reduce((a, r) => a + r.bytes, 0) / results.length / 1024),
    errors: errors.length,
    errorSamples: [...new Set(errors.map((e) => e.error))].slice(0, 3),
  }
  report.push(row)
  console.log(JSON.stringify(row))
  if (errors.length > 0 || row.p95Ms > p95LimitMs) failed = true
}

console.log('')
console.log('| 场景 | 并发 | 请求数 | p50 | p95 | p99 | 最大 | 错误 |')
console.log('|---|---|---|---|---|---|---|---|')
for (const r of report) {
  console.log(`| ${r.scenario} | ${r.concurrency} | ${r.requests} | ${r.p50Ms}ms | ${r.p95Ms}ms | ${r.p99Ms}ms | ${r.maxMs}ms | ${r.errors} |`)
}
if (failed) {
  console.error(`容量压测未达标:存在非 2xx/超时,或 p95 超过 ${p95LimitMs}ms`)
  process.exit(1)
}
console.log(`容量压测达标:${concurrency} 并发下各场景 p95 < ${p95LimitMs}ms(数字仅对当前数据量与本机硬件成立)`)