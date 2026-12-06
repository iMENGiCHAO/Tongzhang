/**
 * A35:MCP 调用审计摘要与脱敏。
 *
 * 财务合规要求「AI 看了什么、做了什么」有据可查,但审计里不能落明文口令、
 * 身份证号、完整银行账号。这里只保留可追溯的最小摘要,敏感键一律打码。
 */

const SENSITIVE_KEY = /pass|pwd|secret|token|idcard|identity|bankcard|bankaccount|cvv|pin/i

export const REDACTED = '[REDACTED]'

export function redact(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input ?? {})) {
    if (SENSITIVE_KEY.test(k)) {
      out[k] = REDACTED
      continue
    }
    if (typeof v === 'string') {
      out[k] = v.length > 120 ? v.slice(0, 120) + '…' : v
      continue
    }
    if (v && typeof v === 'object') {
      out[k] = JSON.stringify(v).slice(0, 200)
      continue
    }
    out[k] = v
  }
  return out
}

/** 生成写入 OperationLog.detail 的调用摘要 */
export function summarizeArgs(name: string, args: any): Record<string, unknown> {
  const a = (args ?? {}) as Record<string, any>
  if (name === 'create_voucher') {
    const entries = Array.isArray(a.entries) ? a.entries : []
    const totalDebit = entries.reduce((s: number, e: any) => s + Number(e?.debit ?? 0), 0)
    const totalCredit = entries.reduce((s: number, e: any) => s + Number(e?.credit ?? 0), 0)
    return {
      tool: name,
      date: a.date,
      memo: typeof a.memo === 'string' ? a.memo.slice(0, 120) : undefined,
      entryCount: entries.length,
      subjects: [...new Set(entries.map((e: any) => e?.subjectCode).filter(Boolean))].slice(0, 20),
      totalDebit: Math.round(totalDebit * 100) / 100,
      totalCredit: Math.round(totalCredit * 100) / 100,
    }
  }
  return { tool: name, ...redact(a) }
}
