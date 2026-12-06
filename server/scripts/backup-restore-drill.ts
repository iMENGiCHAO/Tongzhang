/**
 * A37 恢复演练脚本:
 *
 * 用法: pnpm exec tsx scripts/backup-restore-drill.ts --backup <备份文件> [--keep-db]
 *
 * 流程:
 *   1. 校验 <备份>.sha256(摘要不一致立即失败;缺少校验文件同样失败)
 *   2. 如为 .aes256 加密包,先用 BACKUP_ENCRYPTION_KEY 解密
 *   3. 读取 <备份>.meta.json:确认服务端主版本与 pg_dump 主版本
 *   4. 选同主版本的 pg_restore / psql(版本不一致直接失败,不做兼容旁路)
 *   5. pg_restore 到一次性临时库 tongzhang_restore_drill_<ts>
 *   6. 逐表核对行数:与 meta 记录的「备份时点行数」比对(旧备份无 meta 时退化为与当前源库比对)
 *   7. 输出实测 RTO 与理论 RPO,最后删除临时库(--keep-db 可保留以便排查)
 *
 * 退出码:0=演练通过,1=演练失败
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync, rmSync } from 'node:fs'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { basename, resolve } from 'node:path'
import { CRITICAL_TABLES, parseSha256File, sha256Matches } from '../src/common/backup-chain'
import { detectServerMajor, queryTableCounts, resolvePgTool } from './pg-tool'
import type { PgConn } from './pg-tool'

interface BackupMeta {
  fileName?: string
  createdAt?: string
  database?: string
  serverMajor?: string
  pgDumpPath?: string
  pgDumpMajor?: string
  pgDumpVersion?: string
  sha256?: string
  sizeBytes?: number
  tableCounts?: Record<string, number>
}

function argValue(name: string): string | null {
  const argv = process.argv.slice(2)
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null
}

function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  return new Promise<string>((resolvePromise, reject) => {
    const s = createReadStream(file)
    s.on('data', (chunk) => hash.update(chunk))
    s.on('end', () => resolvePromise(hash.digest('hex')))
    s.on('error', reject)
  })
}

/** 从 DATABASE_URL 拆出连接参数 */
function pgConn(url: string): PgConn {
  const u = new URL(url)
  return {
    host: u.hostname,
    port: u.port || '5432',
    user: decodeURIComponent(u.username || 'postgres'),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  }
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return execFileSync(cmd, args, { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

async function main(): Promise<void> {
  const backupArg = argValue('--backup')
  if (!backupArg) {
    console.error('用法: pnpm exec tsx scripts/backup-restore-drill.ts --backup <备份文件> [--keep-db]')
    process.exit(2)
  }
  const backupPath = resolve(process.cwd(), backupArg)
  if (!existsSync(backupPath)) {
    console.error('[drill] 备份文件不存在:' + backupPath)
    process.exit(1)
  }
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('[drill] 未配置 DATABASE_URL')
    process.exit(1)
  }
  const conn = pgConn(url)
  const env: NodeJS.ProcessEnv = { ...process.env }
  const u = new URL(url)
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password)
  const startedAt = Date.now()

  // 1. 产物 sha256 校验(演练必须基于已校验的备份)
  const base = backupPath.endsWith('.aes256') ? backupPath.slice(0, -'.aes256'.length) : backupPath
  const artifactShaPath = backupPath + '.sha256'
  const metaPath = base + '.meta.json'
  if (!existsSync(artifactShaPath)) {
    console.error('[drill] 未找到校验文件 ' + artifactShaPath + ',拒绝演练(不依赖未校验备份)')
    process.exit(1)
  }
  const expected = parseSha256File(readFileSync(artifactShaPath, 'utf8'), basename(backupPath))
  if (!expected) {
    console.error('[drill] 校验文件格式非法:' + artifactShaPath)
    process.exit(1)
  }
  const actual = await sha256Of(backupPath)
  if (!sha256Matches(expected.sha256, actual)) {
    console.error('[drill] 校验失败:期望 ' + expected.sha256 + ' 实际 ' + actual)
    process.exit(1)
  }
  console.log('[drill] 产物 sha256 校验通过:' + expected.sha256)

  // 2. 元信息(版本与备份时点行数)
  let meta: BackupMeta = {}
  if (existsSync(metaPath)) {
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8')) as BackupMeta
    } catch {
      console.error('[drill] meta 文件解析失败:' + metaPath)
      process.exit(1)
    }
  } else {
    console.warn('[drill] 未找到 meta 文件(旧备份),将按当前服务端主版本恢复并与源库比对')
  }

  // 3. 同主版本工具(版本不一致直接失败)
  const serverMajor = meta.serverMajor ?? detectServerMajor(conn, env)
  const pgRestore = resolvePgTool('pg_restore', serverMajor)
  const psql = resolvePgTool('psql', serverMajor)
  console.log(`[drill] 数据库主版本=${serverMajor} pg_restore=${pgRestore.path} (${pgRestore.version})`)
  if (meta.pgDumpMajor && meta.pgDumpMajor !== pgRestore.major) {
    console.error(`[drill] 恢复工具版本与备份时 pg_dump 版本不一致:备份=${meta.pgDumpMajor} 恢复=${pgRestore.major}`)
    process.exit(1)
  }

  // 4. 解密(如需要)
  let gzPath = backupPath
  if (backupPath.endsWith('.aes256')) {
    const key = process.env.BACKUP_ENCRYPTION_KEY
    if (!key) {
      console.error('[drill] 备份已加密但未提供 BACKUP_ENCRYPTION_KEY')
      process.exit(1)
    }
    gzPath = base + '.decrypted'
    run('openssl', ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-pass', 'env:BACKUP_ENCRYPTION_KEY', '-in', backupPath, '-out', gzPath], {
      ...env,
      BACKUP_ENCRYPTION_KEY: key,
    })
    console.log('[drill] 已解密备份包')
  }

  // 4.1 内容完整性:解密后的明文摘要必须与 meta 记录一致
  if (meta.sha256) {
    const plainSha = await sha256Of(gzPath)
    if (!sha256Matches(meta.sha256, plainSha)) {
      console.error('[drill] 解密后内容摘要与备份时记录不一致,拒绝恢复')
      process.exit(1)
    }
    console.log('[drill] 内容摘要校验通过:' + plainSha)
  }
  // 4.2 解压:pg_restore 不会自动解 gzip,必须先 gunzip 再恢复
  const dumpPayload = base + '.restored.dump'
  await pipeline(createReadStream(gzPath), createGunzip(), createWriteStream(dumpPayload))
  console.log('[drill] 已解压备份包:' + basename(dumpPayload))

  // 5. 建临时库并恢复
  const drillDb = 'tongzhang_restore_drill_' + Date.now()
  try {
    run(psql.path, ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', 'postgres', '-c', 'CREATE DATABASE "' + drillDb + '"'], env)
    console.log('[drill] 已创建临时库:' + drillDb)
    run(pgRestore.path, ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', drillDb, '--no-owner', '--no-privileges', dumpPayload], env)
    console.log('[drill] pg_restore 完成')

    // 6. 逐表核对行数
    const restoredCounts = queryTableCounts(psql.path, conn, drillDb, env)
    const baseline = meta.tableCounts ?? queryTableCounts(psql.path, conn, conn.database, env)
    const baselineKind = meta.tableCounts ? '备份时点' : '当前源库(旧备份无 meta)'
    const mismatches: string[] = []
    for (const table of CRITICAL_TABLES) {
      const b = baseline[table] ?? -1
      const r = restoredCounts[table] ?? -1
      const ok = b === r
      console.log(`[drill] ${table}: ${baselineKind}=${b} 恢复库=${r} ${ok ? 'OK' : 'MISMATCH'}`)
      if (!ok) mismatches.push(table)
    }

    const rtoSec = ((Date.now() - startedAt) / 1000).toFixed(1)
    console.log('[drill] RTO(恢复演练实测耗时)=' + rtoSec + 's')
    console.log('[drill] 理论 RPO ≤ 调度周期(BACKUP_CRON,默认每日一次 → 24h)')
    console.log('[drill] 备份文件=' + basename(base))
    if (meta.createdAt) console.log('[drill] 备份生成时间=' + meta.createdAt)
    if (mismatches.length > 0) {
      console.error('[drill] 演练失败:关键表行数不一致 → ' + mismatches.join(', '))
      process.exit(1)
    }
    console.log('[drill] 演练通过:关键表行数与备份时点一致')
  } finally {
    if (!argValue('--keep-db')) {
      try {
        run(psql.path, ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', 'postgres', '-c', 'DROP DATABASE IF EXISTS "' + drillDb + '" WITH (FORCE)'], env)
        console.log('[drill] 已删除临时库:' + drillDb)
      } catch (e) {
        console.warn('[drill] 临时库删除失败(需手工清理 ' + drillDb + '): ' + (e as Error).message)
      }
    } else {
      console.log('[drill] 保留临时库(需手工清理):' + drillDb)
    }
    if (gzPath !== backupPath && existsSync(gzPath)) {
      try { rmSync(gzPath, { force: true }) } catch { /* ignore */ }
    }
    if (existsSync(dumpPayload)) {
      try { rmSync(dumpPayload, { force: true }) } catch { /* ignore */ }
    }
  }
}

main().catch((e) => {
  console.error('[drill] 未捕获异常:' + e.message)
  process.exit(1)
})