export interface TrendRow {
  month: string
  revenue: number
  expense: number
  profit: number
}

/** 把「仅含有凭证的月份」补齐为连续月份序列,缺失月份按 0 计 */
export function fillTrendMonths(rows: TrendRow[], startYear: number, startMonth: number, count: number): TrendRow[] {
  const byMonth = new Map(rows.map((r) => [r.month, r]))
  const out: TrendRow[] = []
  let y = startYear
  let m = startMonth
  for (let i = 0; i < count; i += 1) {
    const key = `${y}-${String(m).padStart(2, '0')}`
    out.push(byMonth.get(key) ?? { month: key, revenue: 0, expense: 0, profit: 0 })
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out
}
