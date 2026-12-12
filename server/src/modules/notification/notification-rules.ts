/** 实体类型 → 查看/处理该类单据所需权限。未知类型不给任何人发。 */
export const ENTITY_PERMISSION: Record<string, string> = {
  voucher: 'voucher:audit',
  expense_claim: 'expense:approve',
  arap_bill: 'arap:manage',
  statement_line: 'fund:manage',
  invoice: 'invoice:manage',
  payroll: 'payroll:manage',
}

/** 允许站内已知路由,禁止协议、外链、协议相对 URL 与白名单外的路径。 */
export function isDeepLinkAllowed(link: string | null | undefined): boolean {
  if (!link || typeof link !== 'string') return false
  if (!link.startsWith('/') || link.startsWith('//')) return false
  if (/[\r\n\u0000]/.test(link)) return false
  const path = link.split('?')[0].split('#')[0]
  // 归一化 .. 与重复斜杠,防止 /vouchers/../system/xxx 绕过白名单前缀判断。
  const segments: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { segments.pop(); continue }
    segments.push(part)
  }
  const normalized = '/' + segments.join('/')
  const queryOrHash = link.slice(path.length)
  if (/[?&#]/.test(queryOrHash) && /\/\//.test(queryOrHash)) return false
  const allowed = [
    '/vouchers', '/vouchers/new', '/expense/approve', '/expense/mine',
    '/arap', '/fund', '/invoices', '/payrolls', '/dashboard',
    '/reports/balance-sheet', '/reports/income', '/reports/cash-flow',
  ]
  return allowed.some((prefix) => normalized === prefix || normalized.startsWith(prefix + '/'))
}

export interface NotificationCandidate {
  userId: number
  perms: string[]
}

/** 只给对目标实体有处理权限的用户生成通知。 */
export function filterRecipients(candidates: NotificationCandidate[], entityType: string | null | undefined): NotificationCandidate[] {
  const required = entityType ? ENTITY_PERMISSION[entityType] : undefined
  if (!required) return []
  return candidates.filter((candidate) => candidate.perms.includes(required))
}
