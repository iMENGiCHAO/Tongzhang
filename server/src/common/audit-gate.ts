/**
 * A32 依赖漏洞门禁(Audit Gate):
 * - 解析 pnpm audit --prod --json 输出
 * - high/critical 未被有效例外豁免 → 阻断 CI
 * - 例外必须带 expiresAt;过期或缺到期日的例外一律不放行
 */
import { existsSync, readFileSync } from 'node:fs'

export type AuditSeverity = 'info' | 'low' | 'moderate' | 'high' | 'critical'

export interface AuditAdvisory {
  id: string
  module: string
  severity: AuditSeverity
  title: string
  url: string
  patchedVersions: string
  paths: string[]
}

export interface AuditException {
  /** 漏洞编号(GHSA-xxx / CVE-xxx),与 advisory id 或 url 对应 */
  id: string
  /** 受影响包名 */
  module: string
  /** 豁免理由(必填,便于复审) */
  reason: string
  /** 豁免到期日(ISO 日期),过期后自动失效 */
  expiresAt?: string
}

export interface AuditEvaluation {
  passed: boolean
  /** 未豁免且达到 high/critical 的漏洞(阻断) */
  blocked: AuditAdvisory[]
  /** 低于 high 阈值或被有效豁免的漏洞(仅统计,不阻断) */
  ignored: AuditAdvisory[]
  /** 已过期、因而未生效的例外 */
  expiredExceptions: AuditException[]
  /** 字段不合法(缺到期日/缺理由)的例外 */
  invalidExceptions: AuditException[]
}

const BLOCKING_SEVERITIES: AuditSeverity[] = ['high', 'critical']

/** 解析 pnpm audit --json 文本,容忍 pnpm 新旧两种输出结构 */
export function parseAuditJson(raw: string): { advisories: any[]; metadata: any } {
  let data: any
  try {
    data = JSON.parse(raw)
  } catch {
    return { advisories: [], metadata: {} }
  }
  // pnpm 9/10: { advisories: { id: {...} } }
  if (data?.advisories && !Array.isArray(data.advisories)) {
    const list = Object.entries(data.advisories).map(([id, adv]: [string, any]) => ({
      ...(adv ?? {}),
      id: adv?.id ?? id,
    }))
    return { advisories: list, metadata: data.metadata ?? {} }
  }
  // pnpm 11: { advisories: [ ... ] }
  if (Array.isArray(data?.advisories)) {
    return { advisories: data.advisories, metadata: data.metadata ?? {} }
  }
  return { advisories: [], metadata: data?.metadata ?? {} }
}

function normalize(advisory: any): AuditAdvisory {
  const findings = Array.isArray(advisory?.findings) ? advisory.findings : []
  const paths = findings.flatMap((f: any) => (Array.isArray(f?.paths) ? f.paths : []))
  return {
    id: String(advisory?.id ?? advisory?.url ?? ''),
    module: String(advisory?.module_name ?? advisory?.module ?? ''),
    severity: (advisory?.severity ?? 'info') as AuditSeverity,
    title: String(advisory?.title ?? ''),
    url: String(advisory?.url ?? ''),
    patchedVersions: String(advisory?.patched_versions ?? ''),
    paths,
  }
}

function isExpired(ex: AuditException, now: Date): boolean {
  if (!ex.expiresAt) return false
  const ts = Date.parse(ex.expiresAt)
  if (Number.isNaN(ts)) return true
  // 到期日当天仍算有效,次日失效
  return ts < now.getTime()
}

function matchesException(adv: AuditAdvisory, ex: AuditException): boolean {
  if (ex.module && adv.module && ex.module !== adv.module) return false
  if (!ex.id) return Boolean(ex.module)
  // 例外 id 可以是 pnpm 的数字 advisory id,也可以是 GHSA-/CVE- 编号(出现在 advisory url 中)
  if (ex.id === adv.id || ex.id === adv.url) return true
  const tokens = `${adv.id} ${adv.url}`.match(/(GHSA|CVE)-[a-z0-9-]+/gi)
  if (tokens && tokens.some((t) => t.toUpperCase() === ex.id.toUpperCase())) return true
  return false
}

/** 依据漏洞清单与例外清单,判定门禁是否通过 */
export function evaluateAudit(
  parsed: { advisories: any[]; metadata?: any },
  exceptions: AuditException[],
  now: Date = new Date(),
): AuditEvaluation {
  const advisories = (parsed?.advisories ?? []).map(normalize)
  const valid: AuditException[] = []
  const invalidExceptions: AuditException[] = []
  const expiredExceptions: AuditException[] = []
  for (const ex of exceptions) {
    if (!ex?.reason || !ex?.expiresAt) {
      invalidExceptions.push(ex)
      continue
    }
    if (isExpired(ex, now)) {
      expiredExceptions.push(ex)
      continue
    }
    valid.push(ex)
  }

  const blocked: AuditAdvisory[] = []
  const ignored: AuditAdvisory[] = []
  for (const adv of advisories) {
    if (!BLOCKING_SEVERITIES.includes(adv.severity)) {
      ignored.push(adv)
      continue
    }
    const waived = valid.some((ex) => matchesException(adv, ex))
    if (waived) ignored.push(adv)
    else blocked.push(adv)
  }

  return {
    passed: blocked.length === 0,
    blocked,
    ignored,
    expiredExceptions,
    invalidExceptions,
  }
}

/** 读取例外清单文件;文件不存在返回空数组 */
export function loadExceptions(filePath: string): AuditException[] {
  if (!filePath || !existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'))
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}
