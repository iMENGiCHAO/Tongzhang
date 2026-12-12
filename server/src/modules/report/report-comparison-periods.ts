export type ComparisonMode = 'yoy' | 'mom'

/** 对比期的自然月序号;seq=year*12+month。无有效对比期返回 null。 */
export function comparisonSeq(seq: number, mode: ComparisonMode | undefined | string | null): number | null {
  if (mode !== 'yoy' && mode !== 'mom') return null
  const delta = mode === 'yoy' ? 12 : 1
  const target = seq - delta
  return target >= 1 ? target : null
}
