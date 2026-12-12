function partsInTz(date: Date, tz: string): { year: number; month: number; day: number } {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(date) } catch { throw new Error(`非法时区:${tz}`) }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return { year: get('year'), month: get('month'), day: get('day') }
}

export function periodKeyFor(date: Date, tz: string, granularity: 'day' | 'month'): string {
  const { year, month, day } = partsInTz(date, tz)
  const mm = String(month).padStart(2, '0')
  if (granularity === 'month') return `${year}-${mm}`
  return `${year}-${mm}-${String(day).padStart(2, '0')}`
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function previousPeriodKey(key: string): string {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (dayMatch) {
    const d = new Date(Date.UTC(Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3]) - 1))
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
  }
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(key)
  if (!monthMatch) throw new Error(`非法期间:${key}`)
  const y = Number(monthMatch[1])
  const m = Number(monthMatch[2])
  if (m < 1 || m > 12) throw new Error(`非法期间:${key}`)
  if (m === 1) return `${y - 1}-12`
  return `${y}-${String(m - 1).padStart(2, '0')}`
}

/** 审批超时按自然小时计算(不做工作日顺延,首版明确口径)。 */
export function isBusinessDayOverdue(dueAt: Date, now: Date, hours: number): boolean {
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('超时小时数必须为正数')
  return now.getTime() - dueAt.getTime() > hours * 3600000
}

/** 短月取当月最后一日:自然月期间的第 n 日规则落到 min(n, 当月天数)。 */
export function clampDayToMonth(year: number, month: number, day: number): number {
  return Math.max(1, Math.min(day, daysInMonth(year, month)))
}
