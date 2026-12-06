/**
 * A6:结账清单的折旧/工资完成度判定(纯函数,便于单测)。
 *
 * 背景:结账清单原本只查 4 项(上期已结账/无待审凭证/损益已结转/试算平衡),
 * 用户跳过折旧向导与工资流程直接结账,系统照样显示「已结账」——账实不符。
 */

export interface DepCandidate {
  assetId: number
  /** 折旧总额 = 原值 × (1 - 残值率) */
  totalDep: number
  /** 截至上期的累计折旧 */
  accumulated: number
}

export interface DepCheckResult {
  pass: boolean
  detail: string
  pending: number
}

/**
 * @param recordedAssets 本期已计提的资产
 * @param candidates 本期应提资产(已剔除当月新增与已提足资产)
 */
export function depreciationCheck(recordedAssets: Array<{ assetId: number }>, candidates: DepCandidate[]): DepCheckResult {
  const recordedAssetIds = new Set(recordedAssets.map((record) => record.assetId))
  const pendingCandidates = candidates.filter((c) => c.totalDep - c.accumulated > 0.004)
  const pending = pendingCandidates.filter((candidate) => !recordedAssetIds.has(candidate.assetId)).length
  if (pending === 0) {
    return {
      pass: true,
      detail: pendingCandidates.length > 0 ? `本期已计提折旧(${pendingCandidates.length} 项)` : '本期无应提折旧资产',
      pending: 0,
    }
  }
  return { pass: false, detail: `本期还有 ${pending} 项资产未计提折旧`, pending }
}

export interface PayrollCheckResult {
  pass: boolean
  detail: string
}

/**
 * @param batch 本期工资批次(null = 尚未计提)
 * @param activeEmployeeCount 本期在册员工数
 */
export function payrollCheck(batch: { status: number } | null, activeEmployeeCount: number): PayrollCheckResult {
  if (batch && batch.status === 3) return { pass: true, detail: '本期工资已计提并发放' }
  if (batch && batch.status === 2) return { pass: false, detail: '本期工资已计提但未发放' }
  if (batch && batch.status === 1) return { pass: false, detail: '本期工资批次仍在编辑中' }
  if (activeEmployeeCount > 0) {
    return { pass: false, detail: `本期有 ${activeEmployeeCount} 名在册员工,尚未计提工资` }
  }
  return { pass: true, detail: '本期无在册员工,无需计提工资' }
}
