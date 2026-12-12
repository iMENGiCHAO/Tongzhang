/**
 * 小规模并发冒烟(非容量认证):默认 50 并发,验证普通查询 p95 < 2s。
 * 仅在隔离测试服务运行;凭证通过环境变量提供,不写入仓库或日志。
 */
const base = (process.env.LOAD_BASE_URL || 'http://127.0.0.1:3100/api/v1').replace(/\/$/, '')
const username = process.env.LOAD_USERNAME
const password = process.env.LOAD_PASSWORD
const concurrency = Number(process.env.LOAD_CONCURRENCY || 50)
const iterations = Number(process.env.LOAD_ITERATIONS || 10)
const p95LimitMs = Number(process.env.LOAD_P95_LIMIT_MS || 2000)
if (!username || !password) throw new Error('请设置 LOAD_USERNAME / LOAD_PASSWORD(仅使用测试账号)')
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 200) throw new Error('并发数须为 1-200 的整数')
if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000) throw new Error('每 worker 请求数须为 1-1000 的整数')

const loginRes = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username, password }),
  signal: AbortSignal.timeout(15000),
})
const login = await loginRes.json()
if (!loginRes.ok || !login.data?.accessToken) throw new Error(`测试账号登录失败:HTTP ${loginRes.status}`)
const headers = { Authorization: `Bearer ${login.data.accessToken}` }

const paths = (process.env.LOAD_PATHS || '/periods,/vouchers?page=1&pageSize=20,/dashboard/summary,/reports/balance-sheet?periodId=2').split(',')
function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0
}
async function timedGet(path) {
  const started = performance.now()
  try {
    const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(15000) })
    await res.arrayBuffer()
    return { ms: performance.now() - started, status: res.status, error: res.ok ? null : `HTTP ${res.status}` }
  } catch (error) {
    return { ms: performance.now() - started, status: 0, error: error instanceof Error ? error.message : String(error) }
  }
}

let failed = false
for (const path of paths) {
  for (let i = 0; i < Math.min(concurrency, 5); i += 1) await timedGet(path)
  const results = []
  async function worker() {
    for (let i = 0; i < iterations; i += 1) results.push(await timedGet(path))
  }
  const started = performance.now()
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const wallMs = performance.now() - started
  const durations = results.map((r) => r.ms).sort((a, b) => a - b)
  const errors = results.filter((r) => r.error)
  const summary = {
    path,
    concurrency,
    requests: results.length,
    wallMs: Math.round(wallMs),
    meanMs: Math.round(durations.reduce((a, b) => a + b, 0) / durations.length),
    p50Ms: Math.round(percentile(durations, 0.5)),
    p95Ms: Math.round(percentile(durations, 0.95)),
    p99Ms: Math.round(percentile(durations, 0.99)),
    maxMs: Math.round(durations.at(-1) || 0),
    errors: errors.length,
    errorSamples: [...new Set(errors.map((e) => e.error))].slice(0, 3),
  }
  console.log(JSON.stringify(summary))
  if (errors.length > 0 || summary.p95Ms > p95LimitMs) failed = true
}
if (failed) {
  console.error(`并发冒烟未通过:存在非 2xx/超时,或 p95 超过 ${p95LimitMs}ms`)
  process.exit(1)
}
console.log(`并发冒烟通过:${concurrency} 并发,普通查询 p95 < ${p95LimitMs}ms(仅限当前数据规模)`)
