export interface CompareSourceRow {
  rowKey: string
  rowName: string
  indent: number
  bold: boolean
  periodValue: number
  ytdValue: number
}

export interface ReportSnapshot {
  rows: CompareSourceRow[]
  balanceCheck: { balanced: boolean; asset: number; liabilityEquity: number } | null
}

export interface ComparedRow extends CompareSourceRow {
  current: number | null
  previous: number | null
  diff: number | null
  rate: number | null
  comparison: 'matched' | 'added' | 'removed'
}

const r2 = (x: number) => Math.round(x * 100) / 100

/**
 * 按 rowKey 对齐两期报表,差异率用 |对比期| 作分母;
 * 对比期为 0 或任一期间缺行时 rate=null,绝不返回 Infinity/NaN 或伪造 0。
 * 输入报表快照原样保留,平衡校验沿用本期结果。
 */
export function compareReports(current: ReportSnapshot, previous: ReportSnapshot): ReportSnapshot & { rows: ComparedRow[]; summary: { matched: number; added: number; removed: number; zeroBase: number } } {
  const currentMap = new Map(current.rows.map((row) => [row.rowKey, row]))
  const previousMap = new Map(previous.rows.map((row) => [row.rowKey, row]))
  const keys = [...currentMap.keys(), ...previousMap.keys()].filter((key, index, arr) => arr.indexOf(key) === index)
  const currentOrder = new Map(current.rows.map((row, index) => [row.rowKey, index]))
  const previousOrder = new Map(previous.rows.map((row, index) => [row.rowKey, index]))
  keys.sort((a, b) => {
    const ai = currentOrder.get(a) ?? previousOrder.get(a) ?? Number.MAX_SAFE_INTEGER
    const bi = currentOrder.get(b) ?? previousOrder.get(b) ?? Number.MAX_SAFE_INTEGER
    return ai - bi
  })
  const summary = { matched: 0, added: 0, removed: 0, zeroBase: 0 }
  const rows = keys.map((rowKey): ComparedRow => {
    const cur = currentMap.get(rowKey)
    const prev = previousMap.get(rowKey)
    const base = cur ?? prev!
    if (cur && prev) summary.matched += 1
    else if (cur) summary.added += 1
    else summary.removed += 1
    if (cur && prev && prev.periodValue === 0) summary.zeroBase += 1
    const currentValue = cur ? cur.periodValue : null
    const previousValue = prev ? prev.periodValue : null
    const rawDiff = cur && prev ? cur.periodValue - prev.periodValue : null
    // 财务数字必须是有限数:NaN/Infinity/1e308 这类输入一律不进入差异列,
    // 否则前端会显示 NaN% 或 Infinity%,误导用户。
    const diff = rawDiff !== null && Number.isFinite(rawDiff) && Math.abs(rawDiff) < Number.MAX_SAFE_INTEGER ? r2(rawDiff) : null
    const rawRate = cur && prev && prev.periodValue !== 0 && diff !== null ? diff / Math.abs(prev.periodValue) : null
    const rate = rawRate !== null && Number.isFinite(rawRate) && Math.abs(rawRate) < Number.MAX_SAFE_INTEGER ? r2(rawRate) : null
    return {
      rowKey,
      rowName: base.rowName,
      indent: base.indent,
      bold: base.bold,
      periodValue: currentValue ?? 0,
      ytdValue: cur?.ytdValue ?? 0,
      current: currentValue,
      previous: previousValue,
      diff,
      rate,
      comparison: cur && prev ? 'matched' : cur ? 'added' : 'removed',
    }
  })
  return { rows, balanceCheck: current.balanceCheck, summary }
}
