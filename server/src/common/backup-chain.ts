/**
 * A37 备份链核心逻辑(纯函数,便于单测):
 *
 * 备份产物格式:<name>.sql.gz + <name>.sql.gz.sha256 + <name>.sql.gz.meta.json
 * - sha256 校验文件内容为 `<hex>  <fileName>`(sha256sum 兼容格式)
 * - meta.json 记录备份时刻、数据库、服务端主版本与所用 pg_dump 主版本,
 *   供恢复演练校验「用错版本恢复」
 * - 加密使用 openssl aes-256-cbc,口令来自 BACKUP_ENCRYPTION_KEY 环境变量
 *   (为空则不加密,保持明文 gzip 以兼容既有备份下载接口)
 *
 * 本模块不直接执行外部命令,只负责:
 *   - 生成/解析校验和文件名
 *   - 校验 sha256 清单内容与实际文件是否一致
 *   - 校验完整性清单是否覆盖全部备份文件
 *   - 生成 systemd timer / cron 的调度表达式
 *   - 按数据库主版本挑选 pg_dump / pg_restore 可执行文件
 */

export interface Sha256Entry {
  fileName: string
  sha256: string
}

export interface BackupArtifact {
  /** 备份文件名,如 fm-backup-2026-12-06T10-00-00.sql.gz */
  fileName: string
  /** 校验文件文件名,如 fm-backup-...sql.gz.sha256 */
  checksumFileName: string
}

/**
 * 备份/恢复演练必须核对的业务关键表。
 * 表名与 Prisma 模型同名(未使用 @@map),PostgreSQL 中大小写敏感,查询时必须加双引号。
 */
export const CRITICAL_TABLES = [
  'User',
  'Role',
  'Tenant',
  'Period',
  'Subject',
  'Employee',
  'Voucher',
  'VoucherEntry',
  'FixedAsset',
  'OperationLog',
  'ArapBill',
  'ExpenseClaim',
  'PayrollBatch',
] as const

export const CHECKSUM_SUFFIX = '.sha256'
export const META_SUFFIX = '.meta.json'
export const ENCRYPTED_SUFFIX = '.aes256'

/** 生成备份文件名(时间戳可注入,便于测试) */
export function backupFileName(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `fm-backup-${stamp}.dump.gz`
}

/** 生成备份产物文件名 */
export function backupArtifact(fileName: string): BackupArtifact {
  return {
    fileName,
    checksumFileName: `${fileName}${CHECKSUM_SUFFIX}`,
  }
}

/** 解析 sha256 校验文件内容 → 条目;格式非法返回 null */
export function parseSha256File(raw: string, expectedFileName?: string): Sha256Entry | null {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
  if (lines.length !== 1) return null
  const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(lines[0])
  if (!m) return null
  const [, sha256, fileName] = m
  if (expectedFileName && fileName !== expectedFileName) return null
  return { fileName, sha256 }
}

/** 生成 sha256 校验文件内容(sha256sum 兼容格式) */
export function formatSha256File(fileName: string, sha256: string): string {
  return `${sha256}  ${fileName}\n`
}

/** 比较实际摘要与期望摘要(大小写不敏感) */
export function sha256Matches(expected: string, actual: string): boolean {
  const a = expected.trim().toLowerCase()
  const b = actual.trim().toLowerCase()
  return a.length === 64 && a === b
}

export interface IntegrityReport {
  ok: boolean
  /** 缺少校验文件的备份 */
  missingChecksum: string[]
  /** 校验文件存在但内容不匹配 */
  mismatched: string[]
  /** 校验文件格式非法 */
  malformed: string[]
}

/**
 * 校验备份目录完整性:
 * - 每个备份文件都必须有配套 .sha256
 * - .sha256 内容格式必须合法且与实际摘要一致
 */
export function verifyBackupIntegrity(
  files: { fileName: string; sha256: string }[],
  checksums: { fileName: string; content: string }[],
): IntegrityReport {
  const checksumMap = new Map(checksums.map((c) => [c.fileName, c.content]))
  const missingChecksum: string[] = []
  const mismatched: string[] = []
  const malformed: string[] = []
  for (const f of files) {
    const checksumName = `${f.fileName}${CHECKSUM_SUFFIX}`
    const content = checksumMap.get(checksumName)
    if (content === undefined) {
      missingChecksum.push(f.fileName)
      continue
    }
    const entry = parseSha256File(content, f.fileName)
    if (!entry) {
      malformed.push(checksumName)
      continue
    }
    if (!sha256Matches(entry.sha256, f.sha256)) mismatched.push(f.fileName)
  }
  return {
    ok: missingChecksum.length === 0 && mismatched.length === 0 && malformed.length === 0,
    missingChecksum,
    mismatched,
    malformed,
  }
}

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/**
 * cron 星期字段 → systemd 星期表达式:
 * - `*` → `*`
 * - `0`/`7` → `Sun`,`1` → `Mon` …
 * - `1-5` → `Mon..Fri`
 * - `0,3` → `Sun,Wed`
 * 步长表达式(如每 2 天一次)与越界值直接抛错,避免静默退化成每天执行。
 */
export function cronDowToSystemd(dow: string): string {
  const field = dow.trim()
  if (field === '*') return '*'
  if (field.includes('/')) throw new Error(`cron 星期步长表达式暂不支持(会静默改变执行频率): ${field}`)
  const parts = field.split(',').map((part) => {
    const range = /^(\d)-(\d)$/.exec(part)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (from > 7 || to > 7) throw new Error(`cron 星期字段越界: ${part}`)
      return `${DOW_NAMES[from % 7]}..${DOW_NAMES[to % 7]}`
    }
    if (!/^\d$/.test(part)) throw new Error(`cron 星期字段非法: ${part}`)
    const n = Number(part)
    if (n > 7) throw new Error(`cron 星期字段越界: ${part}`)
    return DOW_NAMES[n % 7]
  })
  return parts.join(',')
}

/**
 * 生成 systemd OnCalendar 表达式:
 * BACKUP_CRON 形如 `0 3 * * *`(分 时 日 月 周),转成 systemd 的 `*-*-* 03:00:00`。
 * 星期必须保留:`0 4 * * 0` → `Sun *-*-* 04:00:00`,不能退化成每天执行。
 */
export function cronToSystemdOnCalendar(cron: string): string {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error(`cron 表达式格式错误(需要 5 个字段): ${cron}`)
  const [minute, hour, dom, month, dow] = parts
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`
  const systemdDow = cronDowToSystemd(dow)
  return systemdDow === '*' ? `*-*-* ${time}` : `${systemdDow} *-*-* ${time}`
}

/**
 * 生成 cron 调度行(供 crontab -e 使用):
 * 例:`0 3 * * * cd /srv/tongzhang && /usr/local/bin/pnpm --dir server run backup:run`
 */
export function cronLine(cron: string, command: string): string {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error(`cron 表达式格式错误(需要 5 个字段): ${cron}`)
  return `${parts.join(' ')} ${command}`
}

/** 解析 PostgreSQL 主版本号:'16.15 (Homebrew)' → '16' */
export function parseServerMajor(versionString: string): string {
  const first = versionString.trim().split(/\s+/)[0] ?? ''
  return first.split('.')[0] ?? ''
}

/** 解析 pg 工具版本输出主版本:'pg_dump (PostgreSQL) 16.15 (Homebrew)' → '16' */
export function majorOfToolVersion(versionOutput: string): string | null {
  const m = /(\d+)\.(\d+)/.exec(versionOutput)
  return m ? m[1] : null
}

/** pg 工具主版本是否与数据库主版本一致(两端都必须已知) */
export function samePgMajor(toolMajor: string | null, serverMajor: string | null): boolean {
  if (!toolMajor || !serverMajor) return false
  return toolMajor === serverMajor
}

export type PgToolName = 'pg_dump' | 'pg_restore' | 'psql'

export interface PgToolCandidate {
  /** 可执行文件路径或 PATH 中的命令名 */
  path: string
  /** 命中来源:显式指定目录 / 与数据库同主版本 / Postgres.app / PATH 兜底 */
  source: 'explicit' | 'versioned' | 'postgres-app' | 'path'
  /** 该候选对应的 pg 主版本(PATH 兜底为未知) */
  major?: string
}

/**
 * 候选 pg_dump / pg_restore 路径(按优先级):
 * - 显式指定 BACKUP_PG_BIN_DIR
 * - Homebrew 的 postgresql@<major> 目录(与数据库同主版本)
 * - Postgres.app
 * - PATH 兜底(版本可能不匹配,调用方须再校验)
 */
export function pgToolCandidates(
  major: string,
  tool: PgToolName,
  explicitDir?: string,
): PgToolCandidate[] {
  const list: PgToolCandidate[] = []
  const dir = explicitDir ?? process.env.BACKUP_PG_BIN_DIR
  if (dir) list.push({ path: `${dir}/${tool}`, source: 'explicit' })
  if (major) {
    list.push({ path: `/usr/local/opt/postgresql@${major}/bin/${tool}`, source: 'versioned', major })
    list.push({ path: `/opt/homebrew/opt/postgresql@${major}/bin/${tool}`, source: 'versioned', major })
  }
  list.push({ path: `/Applications/Postgres.app/Contents/Versions/latest/bin/${tool}`, source: 'postgres-app' })
  list.push({ path: tool, source: 'path' })
  return list
}

/**
 * 从候选中选出可用的 pg 工具:
 * - 带路径的候选用 exists 判定存在性
 * - PATH 兜底仅在 allowPathFallback 为 true 时可选(版本需由调用方校验)
 */
export function selectPgTool(
  candidates: PgToolCandidate[],
  exists: (p: string) => boolean,
  options: { allowPathFallback?: boolean } = {},
): PgToolCandidate | null {
  const allowPath = options.allowPathFallback !== false
  for (const c of candidates) {
    if (c.source === 'path' && !allowPath) continue
    if (exists(c.path)) return c
  }
  return null
}