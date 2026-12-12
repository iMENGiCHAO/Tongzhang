import { compareReports } from './report-comparison'
import { comparisonSeq, type ComparisonMode } from './report-comparison-periods'

export function parseCompareMode(value: unknown): ComparisonMode | null {
  return value === 'yoy' || value === 'mom' ? value : null
}

/** 在已有 buildReport 之上叠加对比结果;比较期无 rows 时返回 comparison=null。 */
export async function buildComparisonReport(
  reports: { buildReport: (tenantId: number, code: 'BS' | 'IS', endSeq: number) => Promise<any> },
  tenantId: number,
  code: 'BS' | 'IS',
  endSeq: number,
  mode: ComparisonMode | null,
  isYearToDate = false,
): Promise<{ data: any; comparison: any | null; mode: ComparisonMode | null }> {
  const data = await reports.buildReport(tenantId, code, endSeq)
  if (!mode) return { data, comparison: null, mode: null }
  // 年累计(fromMonth 区间)与单期对比口径不同,混列会把不同期间的数字摆在一起
  if (isYearToDate) return { data, comparison: null, mode: null }
  const prevSeq = comparisonSeq(endSeq, mode)
  if (prevSeq === null) return { data, comparison: null, mode }
  const previous = await reports.buildReport(tenantId, code, prevSeq)
  if (!previous?.rows?.length) return { data, comparison: null, mode }
  return { data, comparison: compareReports(data, previous), mode }
}
