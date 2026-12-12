/**
 * 数据库连接池配置。
 *
 * 背景:Prisma 默认连接池只有 5 个连接(connection_limit=5, timeout=10s)。
 * 容量实测中,20 并发请求报表时 59/100 返回 500,日志为
 *   Timed out fetching a new connection from the connection pool
 * 原因是报表聚合是长查询,几个并发就能占满 5 个连接,其余请求排队 10 秒后超时。
 *
 * 因此连接数必须显式配置:默认给到能支撑常规并发的值,并允许部署时用
 * DB_POOL_SIZE 覆盖;同时设上界,避免把数据库 max_connections 打满。
 */

/** 默认连接数:足够支撑常规并发,又不至于让单实例吃满数据库 */
export const DEFAULT_POOL_SIZE = 20

/** 上界:超过这个值应通过 pgbouncer 等中间件解决,而不是继续加连接 */
export const MAX_POOL_SIZE = 50

export function resolvePoolSize(raw: string | undefined): number {
  if (raw === undefined || raw === null || `${raw}`.trim() === '') return DEFAULT_POOL_SIZE
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return DEFAULT_POOL_SIZE
  return Math.min(n, MAX_POOL_SIZE)
}

/**
 * 把 connection_limit 注入 DATABASE_URL。
 * 已有 connection_limit 时以入参为准(部署显式配置优先于库里的旧值),
 * 保证结果里只出现一次该参数。
 */
export function buildDatabaseUrl(rawUrl: string, poolSize: number): string {
  const url = new URL(rawUrl)
  url.searchParams.set('connection_limit', String(poolSize))
  // URLSearchParams.set 会覆盖同名参数,不会重复;此处再兜一层防御
  const seen = new Set<string>()
  const pairs: string[] = []
  url.searchParams.forEach((value, key) => {
    if (seen.has(key)) return
    seen.add(key)
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  })
  url.search = pairs.length ? `?${pairs.join('&')}` : ''
  return url.toString()
}
/** 解析 .env 文本为键值对(忽略注释与空行,保留值中的 =,去掉成对引号) */
export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/** 把 .env 解析结果补进目标环境(不覆盖已有值) */
export function applyEnvDefaults(parsed: Record<string, string>, target: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(parsed)) {
    if (!target[key]) target[key] = value
  }
}