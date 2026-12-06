/**
 * 报销审批阈值文案(A22)
 *
 * 旧版在「财务业务规则」弹窗和流程图节点里把 5000 写死,
 * 账套参数改了页面也不跟着变。这里按当前账套参数动态生成文案,
 * 默认值与后端一致(5000)。
 */

/** 后端 getTenantParams 的默认阈值 */
export const DEFAULT_GM_EXPENSE_THRESHOLD = 5000

/** 归一化阈值:非法值回落到默认 */
export function normalizeThreshold(value: unknown): number {
  // null/undefined/空串 = 没配,回落到默认;0 是显式值,保留
  if (value === null || value === undefined || value === '') return DEFAULT_GM_EXPENSE_THRESHOLD
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return DEFAULT_GM_EXPENSE_THRESHOLD
  return n
}

/** 「财务业务规则」第 ④ 条文案 */
export function buildThresholdRuleText(value: unknown): string {
  const amount = normalizeThreshold(value)
  return `④ 金额 < ${amount} 直走财务,≥ ${amount} 须总经理审批。`
}

/** 「财务业务规则」完整说明(④ 条随阈值动态变化) */
export function buildClaimRuleDescription(value: unknown): string {
  return `① 票据张数 ≥ 1;② 报销金额不得超过票面合计(可填票面合计以做核验);③ 发生日期距今 ≤ 180 天;${buildThresholdRuleText(value)}`
}

/** 审批流阶段标签(总经理审批节点) */
export function buildThresholdStageLabel(value: unknown): string {
  return `≥ ¥${normalizeThreshold(value)} 必走`
}
