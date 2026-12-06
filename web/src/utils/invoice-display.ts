/**
 * 发票台账页面渲染辅助(A15)
 *
 * 后端 invoice.service.ts 的列表接口返回 partner 对象({ code, name }),
 * 旧版适配层把 partner 压成了字符串,模板读 row.partner?.name 恒为 undefined → 「对方单位」全显示 '-'。
 * 这里把页面真正渲染的那一行表达式抽成纯函数,页面与契约测试共用同一份逻辑。
 */

export interface InvoicePartnerRow {
  partner?: { name?: string | null } | null
  title?: string | null
}

/** 「对方单位」列渲染:往来单位名称 → 单据标题 → '-' */
export function invoicePartnerText(row: InvoicePartnerRow): string {
  return row.partner?.name || row.title || '-'
}
