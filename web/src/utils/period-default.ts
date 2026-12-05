/**
 * 期末结账默认期间选择(A14):
 *
 * 语义:"进行中"(status===1)的期间是下一期要结的账。旧逻辑从列表尾部倒扫首个非已结账
 * 期间,会把默认值选到未来最远月份(如 2027-12),而真实应结账期间是 2026-02。
 *
 * 规则:取首个 status===1 的期间(列表按年月升序);全部结账/无进行中时,
 * 兜底最后一个期间便于回看;起始月之前未开始(status=0)的前导期间会被自然跳过。
 */
export interface PeriodLike {
  id: number
  year: number
  month: number
  status: number
}

export function pickDefaultClosingPeriod(list: PeriodLike[] | null | undefined): PeriodLike | null {
  const periods = Array.isArray(list) ? list : []
  if (!periods.length) return null
  const open = periods.find((p) => Number(p.status) === 1)
  return open ?? periods[periods.length - 1]
}
