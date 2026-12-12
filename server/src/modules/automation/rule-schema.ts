export type RuleDefinition = {
  action: 'approval_timeout_reminder' | 'reconciliation_suggestion'
  timezone: string
  params: Record<string, unknown>
}

const DANGEROUS = /eval|sql|script|exec|function|constructor|__proto__|prototype|require\(|process\.|child_process/i

/**
 * 声明式规则白名单校验:只允许两种 action 与固定参数字段,任何函数/SQL/未知字段一律拒绝。
 * 定义是纯数据,永不被 eval 或拼进 SQL。
 */
export function validateRuleDefinition(input: unknown): { ok: true; value: RuleDefinition } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['定义必须是对象'] }
  const raw = input as Record<string, unknown>
  const allowedTop = ['action', 'timezone', 'params']
  for (const key of Object.keys(raw)) if (!allowedTop.includes(key)) errors.push(`未知字段:${key}`)
  if (typeof raw.action !== 'string' || !['approval_timeout_reminder', 'reconciliation_suggestion'].includes(raw.action)) {
    errors.push('action 必须为允许的声明式动作')
  }
  if (typeof raw.timezone !== 'string' || !raw.timezone) errors.push('timezone 必须是 IANA 时区')
  if (!raw.params || typeof raw.params !== 'object' || Array.isArray(raw.params)) {
    errors.push('params 必须是对象')
  } else {
    const p = raw.params as Record<string, unknown>
    const keys = Object.keys(p)
    if (keys.some((k) => DANGEROUS.test(k))) errors.push('参数字段包含危险标识')
    if (Object.values(p).some((v) => typeof v === 'string' && DANGEROUS.test(v))) errors.push('参数值包含危险代码/SQL')
    if (raw.action === 'approval_timeout_reminder') {
      const extra = keys.filter((k) => !['entityType', 'timeoutHours'].includes(k))
      if (extra.length) errors.push('审批超时规则存在未知参数:' + extra.join(','))
      if (p.entityType !== undefined && p.entityType !== 'voucher' && p.entityType !== 'expense_claim') errors.push('entityType 非法')
      const h = p.timeoutHours
      if (typeof h !== 'number' || !Number.isFinite(h) || h < 1 || h > 720) errors.push('timeoutHours 必须为 1-720 的自然小时')
    } else if (raw.action === 'reconciliation_suggestion') {
      const extra = keys.filter((k) => !['accountId', 'tolerance'].includes(k))
      if (extra.length) errors.push('对账建议规则存在未知参数:' + extra.join(','))
      if (p.accountId !== undefined && (!Number.isInteger(p.accountId) || (p.accountId as number) <= 0)) errors.push('accountId 非法')
      if (p.tolerance !== undefined && (typeof p.tolerance !== 'number' || p.tolerance < 0 || p.tolerance > 100)) errors.push('tolerance 非法')
    }
  }
  if (errors.length) return { ok: false, errors }
  return { ok: true, value: { action: raw.action as RuleDefinition['action'], timezone: raw.timezone as string, params: { ...(raw.params as Record<string, unknown>) } } }
}
