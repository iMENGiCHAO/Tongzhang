const PERIOD_KEY = /^\d{4}-(0[1-9]|1[0-2])$/

const ALLOWED_DEEPLINK_PREFIX = [
  '/vouchers', '/expense/approve', '/expense/mine', '/arap', '/fund',
  '/invoices', '/reports/balance-sheet', '/reports/income', '/reports/cash-flow',
  '/reports/balance-summary', '/reports/detail-ledger', '/dashboard', '/notifications',
]

function deepLinkAllowed(link: unknown): boolean {
  if (typeof link !== 'string' || !link.startsWith('/') || link.startsWith('//')) return false
  // 先解码再归一化:否则 %2e%2e / %2f / %5c 会在前端解码后逃出白名单。
  let decoded = link
  try { decoded = decodeURIComponent(link) } catch { return false }
  if (decoded.includes('\\') || /%2e|%2f|%5c/i.test(decoded)) return false
  const path = decoded.split('?')[0].split('#')[0]
  const segments: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { segments.pop(); continue }
    segments.push(part)
  }
  const normalized = '/' + segments.join('/')
  return ALLOWED_DEEPLINK_PREFIX.some((p) => normalized === p || normalized.startsWith(p + '/'))
}

export interface AiCitation { label: string; deepLink: string }

export interface AiAnswerInput {
  answer?: unknown
  periodKey?: unknown
  citations?: unknown
  reason?: unknown
}

export type AiAnswerResult =
  | { ok: true; answer: string; periodKey: string; citations: AiCitation[] }
  | { ok: false; reason: string }

/**
 * 回答契约:必须有期间、至少一条可追溯引用、非空答案;
 * 证据不足或含敏感内容一律拒答,绝不让模型编造数字。
 */
export function validateAnswer(input: AiAnswerInput): AiAnswerResult {
  if (!input || typeof input !== 'object') return { ok: false, reason: 'insufficient_evidence' }
  if (input.reason === 'insufficient_evidence') return { ok: false, reason: 'insufficient_evidence' }
  if (typeof input.answer !== 'string' || !input.answer.trim()) return { ok: false, reason: 'insufficient_evidence' }
  if (typeof input.periodKey !== 'string' || !PERIOD_KEY.test(input.periodKey)) return { ok: false, reason: 'invalid_period' }
  if (!Array.isArray(input.citations) || input.citations.length === 0) return { ok: false, reason: 'missing_citation' }
  const citations: AiCitation[] = []
  for (const raw of input.citations) {
    const c = raw as { label?: unknown; deepLink?: unknown }
    if (typeof c?.label !== 'string' || !c.label.trim()) return { ok: false, reason: 'missing_citation' }
    if (!deepLinkAllowed(c.deepLink)) return { ok: false, reason: 'invalid_citation_link' }
    citations.push({ label: c.label, deepLink: c.deepLink as string })
  }
  if (/(sk-[A-Za-z0-9]{8,}|AI_API_KEY\s*=|Bearer\s+[A-Za-z0-9._-]{12,})/.test(input.answer)) {
    return { ok: false, reason: 'sensitive_content' }
  }
  return { ok: true, answer: input.answer.trim(), periodKey: input.periodKey, citations }
}
