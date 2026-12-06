/**
 * A35:MCP 工具参数约束。
 *
 * 原来十个工具的参数几乎都是 z.number() / z.string(),月份、页码、金额、分录行数都没有上下界,
 * 模型(或恶意提示注入)可以传入 month=999、pageSize=999999、十万行分录把后端打穿。
 * 这里用 zod 收紧边界,并在入口处统一校验,给出人能看懂的拒绝理由。
 */
import { z } from 'zod'

export const TOOL_NAMES = [
  'list_periods',
  'get_dashboard',
  'get_balance_sheet',
  'get_income_statement',
  'get_cash_flow',
  'query_subject_balances',
  'query_vouchers',
  'query_arap_aging',
  'query_expense_claims',
  'create_voucher',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

const year = z.number().int().min(2000).max(2100)
const month = z.number().int().min(1).max(12)
const periodId = z.number().int().positive()
const level = z.number().int().min(1).max(10)
const page = z.number().int().min(1).max(100000)
const pageSize = z.number().int().min(1).max(200)
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期必须是 YYYY-MM-DD')
const money = z.number().finite().min(0).max(1e12)
const voucherStatus = z.number().int().min(0).max(2)
const claimStatus = z.number().int().min(0).max(6)

const entry = z
  .object({
    summary: z.string().min(1).max(200),
    subjectCode: z.string().min(1).max(32),
    debit: money.optional(),
    credit: money.optional(),
    departmentName: z.string().max(64).optional(),
  })
  .strict()

export const toolArgSchemas: Record<ToolName, z.ZodTypeAny> = {
  list_periods: z.object({}).strict(),
  get_dashboard: z.object({}).strict(),
  get_balance_sheet: z.object({ periodId: periodId.optional() }).strict(),
  get_income_statement: z.object({ periodId: periodId.optional() }).strict(),
  get_cash_flow: z.object({ year, month }).strict(),
  query_subject_balances: z.object({ year, month, level: level.optional() }).strict(),
  query_vouchers: z.object({
    page: page.optional(),
    pageSize: pageSize.optional(),
    from: dateStr.optional(),
    to: dateStr.optional(),
    status: voucherStatus.optional(),
  }).strict(),
  query_arap_aging: z.object({}).strict(),
  query_expense_claims: z.object({ status: claimStatus.optional() }).strict(),
  create_voucher: z
    .object({
      date: dateStr,
      memo: z.string().max(200).optional(),
      entries: z.array(entry).min(2).max(50),
    })
    .strict(),
}

export interface ValidationResult {
  ok: boolean
  /** 拒绝原因(面向模型的可读文本) */
  reason?: string
}

/** 校验工具入参;不通过时给出可读原因,便于模型自我纠正 */
export function validateToolArgs(name: string, args: unknown): ValidationResult {
  const schema = toolArgSchemas[name as ToolName]
  if (!schema) return { ok: false, reason: `未知工具 ${name}` }
  const parsed = schema.safeParse(args ?? {})
  if (parsed.success) return { ok: true }
  const first = parsed.error.issues[0]
  const path = first?.path?.length ? first.path.join('.') : '参数'
  return { ok: false, reason: `参数不合法:${path} ${first?.message ?? ''}`.trim() }
}
