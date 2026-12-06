/**
 * A37 备份链的 PG 客户端解析(backup-run 与 backup-restore-drill 共用):
 *
 * 目标:备份与恢复必须使用与数据库服务端**同主版本**的 pg_dump / pg_restore / psql。
 * 否则会出现两类真实故障:
 *   1) pg_dump 比服务端新 → 直接失败,备份链形同虚设;
 *   2) 用旧版客户端恢复新版库 → 静默丢对象/类型,备份不可用。
 * 版本不一致时一律 fail-closed(抛错),不静默降级到 PATH 上的其它版本。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  majorOfToolVersion,
  parseServerMajor,
  pgToolCandidates,
  selectPgTool,
  samePgMajor,
  CRITICAL_TABLES,
} from '../src/common/backup-chain'
import type { PgToolName } from '../src/common/backup-chain'

export interface PgConn {
  host: string
  port: string
  user: string
  database: string
}

export interface ResolvedPgTool {
  path: string
  major: string
  version: string
  source: string
}

/** 读取 pg 工具版本输出(不可用返回 null) */
export function toolVersion(toolPath: string): string | null {
  try {
    return execFileSync(toolPath, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return null
  }
}

/** 命令是否存在于 PATH */
export function commandExists(command: string): boolean {
  if (command.includes('/')) return existsSync(command)
  try {
    execFileSync('which', [command], { stdio: ['ignore', 'pipe', 'pipe'] })
    return true
  } catch {
    return false
  }
}

/**
 * 按数据库主版本挑选 pg 工具。
 * 找不到或主版本不一致时抛错(fail-closed),由调用方终止备份/演练。
 */
export function resolvePgTool(tool: PgToolName, serverMajor: string, explicitDir?: string): ResolvedPgTool {
  const candidates = pgToolCandidates(serverMajor, tool, explicitDir)
  const picked = selectPgTool(candidates, (p) => commandExists(p))
  if (!picked) {
    throw new Error(
      `未找到可用的 ${tool}(数据库主版本 ${serverMajor});请安装 postgresql@${serverMajor} 客户端,` +
        `或设置 BACKUP_PG_BIN_DIR 指向正确目录。`,
    )
  }
  const version = toolVersion(picked.path)
  const major = majorOfToolVersion(version ?? '')
  if (!samePgMajor(major, serverMajor)) {
    throw new Error(
      `${tool} 主版本与数据库不一致:工具=${picked.path}(${version ?? '版本未知'}) 数据库主版本=${serverMajor}。` +
        `请安装同主版本客户端,或设置 BACKUP_PG_BIN_DIR 指向正确目录。`,
    )
  }
  return { path: picked.path, major: major as string, version: version ?? '', source: picked.source }
}

/**
 * 探测数据库服务端主版本。
 * 优先连库执行 `SHOW server_version`(最准确);连不上时退回本机 psql 版本,
 * 随后的工具版本校验会拦住不匹配的情况。
 */
export function detectServerMajor(conn: PgConn, env: NodeJS.ProcessEnv): string {
  const psql = process.env.BACKUP_PSQL_BIN || 'psql'
  try {
    const out = execFileSync(
      psql,
      ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', conn.database, '-tAc', 'SHOW server_version'],
      { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const major = parseServerMajor(out)
    if (major) return major
  } catch {
    // 连不上时回退到本机 psql 版本
  }
  const local = toolVersion(psql)
  const major = majorOfToolVersion(local ?? '')
  if (major) return major
  throw new Error('无法探测 PostgreSQL 服务端版本(psql 不可用)')
}
/**
 * 统计关键表行数(用于「备份时点」与「恢复后」逐表比对)。
 * 表名来自 CRITICAL_TABLES 常量,非用户输入,无注入风险。
 */
export function queryTableCounts(
  psqlPath: string,
  conn: PgConn,
  database: string,
  env: NodeJS.ProcessEnv,
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const table of CRITICAL_TABLES) {
    const sql = 'SELECT count(*)::int FROM "' + table + '"'
    const stdout = execFileSync(
      psqlPath,
      ['-h', conn.host, '-p', conn.port, '-U', conn.user, '-d', database, '-tAc', sql],
      { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    counts[table] = Number(stdout.trim()) || 0
  }
  return counts
}