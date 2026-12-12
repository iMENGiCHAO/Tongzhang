import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDatabaseUrl, resolvePoolSize, parseEnvFile, applyEnvDefaults } from './prisma-pool'

/**
 * 连接池容量回归。
 *
 * 实测:20 并发打报表时 59/100 请求返回 500,日志为
 *   Timed out fetching a new connection from the connection pool
 *   (connection limit: 5, timeout: 10)
 * Prisma 默认连接池只有 5 个连接,报表长查询会占满它,
 * 其余请求在队列里等到 10 秒超时 → P2024 → 500。
 *
 * 必须显式配置 connection_limit(可按环境变量覆盖),并保证 URL 处理是幂等的。
 */

test('连接池大小默认值必须明显大于 5,且支持环境变量覆盖', () => {
  assert.ok(resolvePoolSize(undefined) > 5, '默认连接数必须大于 Prisma 的 5,否则并发下必然排队超时')
  assert.equal(resolvePoolSize('20'), 20)
  assert.equal(resolvePoolSize('0'), resolvePoolSize(undefined), '非法值应回落到默认值')
  assert.equal(resolvePoolSize('abc'), resolvePoolSize(undefined), '非法值应回落到默认值')
})

test('连接池大小必须有上界,避免把数据库连接打满', () => {
  const huge = resolvePoolSize('100000')
  assert.ok(huge <= 100, `连接数必须有上限(实际 ${huge}),否则会耗尽数据库 max_connections`)
})

test('DATABASE_URL 注入 connection_limit 且保持原有参数', () => {
  const out = buildDatabaseUrl('postgresql://u@127.0.0.1:5432/db?schema=public', 20)
  const url = new URL(out)
  assert.equal(url.searchParams.get('connection_limit'), '20')
  assert.equal(url.searchParams.get('schema'), 'public', '原有参数必须保留')
})

test('已有 connection_limit 时以显式配置为准,不重复叠加', () => {
  const out = buildDatabaseUrl('postgresql://u@127.0.0.1:5432/db?connection_limit=3', 20)
  const url = new URL(out)
  assert.equal(url.searchParams.get('connection_limit'), '20', '应以环境变量/默认值为准')
  assert.equal((out.match(/connection_limit/g) ?? []).length, 1, '不能出现重复参数')
})
// ---- I2 回归:.env 部署方式下连接池必须生效 ----

test('从 .env 文本解析 DATABASE_URL(不依赖 Prisma 内部加载时机)', () => {
  // 审查 I2:PrismaService 构造函数读 process.env,而 .env 由 Prisma Client
  // 在 super() 内部才加载 —— 构造时读不到,connection_limit 静默失效。
  // 因此需要一个显式的 .env 解析,在构造前把 DATABASE_URL 放进 process.env。
  const env = [
    '# 注释行',
    'DATABASE_URL="postgresql://u@127.0.0.1:5432/db?schema=public"',
    'DB_POOL_SIZE=33',
    '',
    'JWT_SECRET=abc=def',
  ].join('\n')
  const parsed = parseEnvFile(env)
  assert.equal(parsed.DATABASE_URL, 'postgresql://u@127.0.0.1:5432/db?schema=public')
  assert.equal(parsed.DB_POOL_SIZE, '33')
  assert.equal(parsed.JWT_SECRET, 'abc=def', '值里的 = 必须保留')
  assert.equal(parsed['# 注释行'], undefined, '注释行必须忽略')
})

test('.env 加载必须不覆盖已存在的环境变量(docker 注入优先)', () => {
  const parsed = { DATABASE_URL: 'from-dotenv', DB_POOL_SIZE: '5' }
  const target: Record<string, string | undefined> = { DATABASE_URL: 'from-docker' }
  applyEnvDefaults(parsed, target)
  assert.equal(target.DATABASE_URL, 'from-docker', '已存在的环境变量优先,不能被 .env 覆盖')
  assert.equal(target.DB_POOL_SIZE, '5', '缺失的变量由 .env 补齐')
})