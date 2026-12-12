export interface MatchLine {
  id: number
  amount: number | string | { toString(): string }
  date: Date
  memo?: string | null
}

export interface MatchJournal {
  id: number
  amount: number
  direction: '收' | '付'
  date: Date | string
  summary: string
  voucherWord?: string
  voucherNo?: number
}

export interface MatchCandidate {
  entryId: number
  date: Date | string
  summary: string
  voucherWord?: string
  voucherNo?: number
  amount: number
  direction: '收' | '付'
  dayDiff: number
}

export interface MatchPreviewRow {
  lineId: number
  status: 'suggested' | 'ambiguous' | 'unmatched'
  suggestedEntryId: number | null
  candidates: MatchCandidate[]
  reason: string
}

const DAY_MS = 86400000

/**
 * 计算建议而非执行勾兑:金额绝对值、收支方向、日期三项一致,
 * 且候选与流水都一对一。多候选永远交给人,不擅自取第一笔。
 */
export function buildMatchPreview(
  lines: MatchLine[],
  journals: MatchJournal[],
  usedEntryIds: Set<number> = new Set(),
): MatchPreviewRow[] {
  const occupied = new Set(usedEntryIds)
  return lines.map((line) => {
    const amount = Math.abs(Number(line.amount))
    const direction = Number(line.amount) > 0 ? '收' : '付'
    const candidates = journals.filter((journal) => {
      if (occupied.has(journal.id) || journal.direction !== direction) return false
      if (Math.abs(journal.amount - amount) >= 0.005) return false
      return Math.abs(new Date(journal.date).getTime() - line.date.getTime()) <= 3 * DAY_MS
    }).map((journal) => ({
      entryId: journal.id,
      date: journal.date,
      summary: journal.summary,
      voucherWord: journal.voucherWord,
      voucherNo: journal.voucherNo,
      amount: journal.amount,
      direction: journal.direction,
      dayDiff: Math.round(Math.abs(new Date(journal.date).getTime() - line.date.getTime()) / DAY_MS),
    })).sort((a, b) => a.dayDiff - b.dayDiff || a.entryId - b.entryId)
    if (candidates.length === 1) {
      const candidate = candidates[0]
      occupied.add(candidate.entryId)
      return {
        lineId: line.id,
        status: 'suggested' as const,
        suggestedEntryId: candidate.entryId,
        candidates,
        reason: `金额与方向一致,日期相差 ${candidate.dayDiff} 天,唯一候选`,
      }
    }
    return {
      lineId: line.id,
      status: candidates.length ? 'ambiguous' as const : 'unmatched' as const,
      suggestedEntryId: null,
      candidates,
      reason: candidates.length ? `存在 ${candidates.length} 个候选,需人工核对` : '没有金额、方向与日期均匹配的未占用分录',
    }
  })
}
