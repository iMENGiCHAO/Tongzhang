/**
 * 操作日志详情渲染(A5)
 *
 * 后端 OperationLog.detail 是 Prisma Json 字段,返回的是对象/数组。
 * 旧版页面直接 `{{ row.detail }}` 插值,对象会被 String() 成 '[object Object]'。
 * 这里统一把详情序列化成可读文本,页面与测试共用。
 */

/** 多行可读文本(用于 tooltip 展开) */
export function formatLogDetail(detail: unknown): string {
  if (detail === null || detail === undefined || detail === '') return ''
  if (typeof detail === 'string') return detail
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail)
  try {
    const text = JSON.stringify(detail, null, 2)
    return text ?? ''
  } catch {
    return String(detail)
  }
}

/** 单行摘要(用于表格单元格) */
export function formatLogDetailLine(detail: unknown): string {
  const text = formatLogDetail(detail)
  if (!text) return ''
  return text.replace(/\s+/g, ' ').trim()
}
