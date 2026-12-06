/**
 * A37 备份链执行脚本:
 *
 * 用法: pnpm exec tsx scripts/backup-run.ts [--dir <备份目录>] [--keep <保留份数>]
 *
 * 流程:
 *   1. 探测数据库服务端主版本 → 选同主版本的 pg_dump(版本不一致直接失败)
 *   2. pg_dump -Fc → <name>.dump
 *   3. gzip      → <name>.sql.gz
 *   4. sha256    → <name>.sql.gz.sha256
 *   5. 元信息    → <name>.sql.gz.meta.json(记录 pg_dump 版本,供恢复演练校验)
 *   6. 可选加密 → <name>.sql.gz.aes256 (BACKUP_ENCRYPTION_KEY 非空时,openssl aes-256-cbc)
 *   7. 清理过期备份(保留最近 --keep 份,默认 14)
 *
 * 环境变量:
 *   DATABASE_URL          必填,PostgreSQL 连接串
 *   BACKUP_DIR            备份目录,默认 ./backups
 *   BACKUP_ENCRYPTION_KEY 非空则加密(aes-256-cbc)
 *   BACKUP_KEEP           保留份数,默认 14
 *   BACKUP_PG_BIN_DIR     显式指定 pg 客户端目录(优先于自动探测)
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { backupFileName, formatSha256File } from '../src/common/backup-chain'
import { detectServerMajor, queryTableCounts, resolvePgTool } from './pg-tool'
import type { PgConn } from './pg-tool'

function argValue(name: string): string | null {
  const argv = process.argv.slice(2)
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null
}

function backupDir(): string {
  const dir = process.env.BACKUP_DIR || './backups'
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 从 DATABASE_URL 解析连接参数(不含口令),避免 shell 转义 */
function pgConn(): PgConn {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('未配置 DATABASE_URL')
  const u = new URL(url)
  return {
    host: u.hostname,
    port: u.port || '5432',
    user: decodeURIComponent(u.username || 'postgres'),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  }
}

/** 从 DATABASE_URL 解析出 pg_dump 需要的参数,避免 shell 转义 */
function pgArgs(conn: PgConn): string[] {
  return ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', conn.database]
}

function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  return new Promise<string>((resolve, reject) => {
    const s = createReadStream(file)
    s.on('data', (chunk) => hash.update(chunk))
    s.on('end', () => resolve(hash.digest('hex')))
    s.on('error', reject)
  })
}

async function main(): Promise<void> {
  const dir = backupDir()
  const keep = Number(process.env.BACKUP_KEEP || argValue('--keep') || 14)
  const fileName = backupFileName()
  const dumpPath = join(dir, fileName.replace(/\.dump\.gz$/, '.dump'))
  const gzPath = join(dir, fileName)
  const shaPath = `${gzPath}.sha256`
  const metaPath = `${gzPath}.meta.json`

  const env = { ...process.env }
  const url = process.env.DATABASE_URL
  if (url) {
    const u = new URL(url)
    if (u.password) env.PGPASSWORD = decodeURIComponent(u.password)
  }

  console.log(`[backup] 开始备份 → ${fileName}`)
  try {
    const conn = pgConn()
    const serverMajor = detectServerMajor(conn, env)
    const pgDump = resolvePgTool('pg_dump', serverMajor)
    console.log(`[backup] 数据库主版本=${serverMajor} pg_dump=${pgDump.path} (${pgDump.version})`)
    // 1. pg_dump 自定义格式
    execFileSync(pgDump.path, [...pgArgs(conn), '-Fc', '-f', dumpPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    // 2. gzip(gzip 产物即 <name>.dump.gz,内容为 pg_dump custom format)
    execFileSync('gzip', ['-f', dumpPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    if (!existsSync(gzPath)) throw new Error('gzip 产物缺失:' + gzPath)
    // 3. sha256 校验文件
    const digest = await sha256Of(gzPath)
    writeFileSync(shaPath, formatSha256File(fileName, digest), 'utf8')
    // 4. 备份时点的关键表行数(恢复演练据此逐表核对「恢复点 == 备份点」)
    const size = statSync(gzPath).size
    const psql = resolvePgTool('psql', serverMajor)
    const tableCounts = queryTableCounts(psql.path, conn, conn.database, env)
    // 5. 可选加密:密文产物单独出摘要,并删除明文(加密才有意义)
    const key = process.env.BACKUP_ENCRYPTION_KEY
    let artifactFileName = fileName
    let artifactSha256 = digest
    if (key) {
      const encPath = `${gzPath}.aes256`
      execFileSync(
        'openssl',
        ['enc', '-aes-256-cbc', '-salt', '-pbkdf2', '-pass', 'env:BACKUP_ENCRYPTION_KEY', '-in', gzPath, '-out', encPath],
        { env: { ...env, BACKUP_ENCRYPTION_KEY: key }, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      artifactFileName = basename(encPath)
      artifactSha256 = await sha256Of(encPath)
      writeFileSync(`${encPath}.sha256`, formatSha256File(artifactFileName, artifactSha256), 'utf8')
      rmSync(gzPath, { force: true })
      rmSync(shaPath, { force: true })
      console.log(`[backup] 已加密:${artifactFileName} (明文已删除)`)
    }
    // 6. 元信息(记录 pg_dump 版本与产物摘要,恢复演练据此校验「用错版本恢复」与内容完整性)
    writeFileSync(
      metaPath,
      JSON.stringify(
        {
          fileName,
          artifactFileName,
          createdAt: new Date().toISOString(),
          database: conn.database,
          serverMajor,
          pgDumpPath: pgDump.path,
          pgDumpMajor: pgDump.major,
          pgDumpVersion: pgDump.version,
          sha256: digest,
          artifactSha256,
          sizeBytes: size,
          tableCounts,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    console.log(`[backup] 完成:${artifactFileName} (${size} bytes) sha256=${artifactSha256}`)
  } catch (e) {
    // 失败清理半成品,不留 0 字节或损坏备份
    for (const p of [dumpPath, gzPath, shaPath, metaPath, `${gzPath}.aes256`]) {
      try { if (existsSync(p)) rmSync(p, { force: true }) } catch { /* ignore */ }
    }
    console.error(`[backup] 失败:${(e as Error).message}`)
    process.exit(1)
  }

  // 6. 保留策略:只保留最近 keep 份完整备份(gz + sha256 + meta 成组)
  const backups = readdirSync(dir)
    .filter((f) => f.endsWith('.dump.gz') || f.endsWith('.dump.gz.aes256'))
    .map((f) => ({ f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  for (const old of backups.slice(keep)) {
    // 成组清理:备份文件 + 产物摘要 + 基名摘要 + 基名 meta + 基名密文
    const baseName = old.f.replace(/\.aes256$/, '')
    const group = [
      join(dir, old.f),
      `${join(dir, old.f)}.sha256`,
      `${join(dir, baseName)}.sha256`,
      `${join(dir, baseName)}.meta.json`,
      `${join(dir, baseName)}.aes256`,
    ]
    for (const p of group) {
      try { if (existsSync(p)) rmSync(p, { force: true }) } catch { /* ignore */ }
    }
    console.log(`[backup] 清理过期备份:${old.f}`)
  }
}

main().catch((e) => {
  console.error(`[backup] 未捕获异常:${e.message}`)
  process.exit(1)
})