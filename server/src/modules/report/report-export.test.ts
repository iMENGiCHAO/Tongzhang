import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { ReportController } from './report.controller'

/**
 * 报表 xlsx 导出单元测试(不触库):
 * 以 ReportService 实际返回形状构造桩数据,调用 controller 的 format=xlsx 分支,
 * 解析真实 xlsx 字节,验证表格内容非空且字段映射正确。
 */
const COMPANY = '测试公司'
const prisma = { tenant: { findUnique: async () => ({ id: 1, name: COMPANY }) } } as any

function t(v: unknown): string {
  return v == null ? '' : String(v)
}

/** 执行一次导出调用,捕获响应 buffer 并解析为 { grid, wb };grid 为 1 基二维矩阵 */
async function exportGrid(call: (res: any) => Promise<unknown>, sheetName: string) {
  let buf: Buffer | undefined
  const res = { setHeader: () => {}, end: (b: Buffer) => { buf = b } }
  try {
    await call(res)
  } catch (e: any) {
    if (e?.name !== 'ResponseSentError') throw e
  }
  assert.ok(Buffer.isBuffer(buf), '应返回 xlsx buffer')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf as any)
  const ws = wb.getWorksheet(sheetName)
  assert.ok(ws, `应包含工作表 ${sheetName}`)
  const grid: any[][] = []
  ws!.eachRow({ includeEmpty: false }, (row) => {
    const vals: any[] = []
    row.eachCell({ includeEmpty: true }, (cell, col) => { vals[col] = cell.value })
    grid.push(vals)
  })
  return { grid, wb }
}

test('资产负债表 xlsx:按「资产 | 负债及权益」左右对照导出真实行', async () => {
  const reports = {
    resolveSeq: async () => ({ seq: 202601, year: 2026, month: 1, periodId: 7 }),
    buildReport: async () => ({
      rows: [
        { rowKey: 'cash', rowName: '货币资金', indent: 1, bold: false, periodValue: 1000.5, ytdValue: 1000.5 },
        { rowKey: 'ar', rowName: '应收账款', indent: 1, bold: false, periodValue: 2000, ytdValue: 2000 },
        { rowKey: 'total_asset', rowName: '资产总计', indent: 0, bold: true, periodValue: 3000.5, ytdValue: 3000.5 },
        { rowKey: 'ap', rowName: '应付账款', indent: 1, bold: false, periodValue: 1000, ytdValue: 1000 },
        { rowKey: 'total_le', rowName: '负债和所有者权益总计', indent: 0, bold: true, periodValue: 3000.5, ytdValue: 3000.5 },
      ],
      balanceCheck: { balanced: true, asset: 3000.5, liabilityEquity: 3000.5 },
    }),
  }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid, wb } = await exportGrid((res) => controller.balanceSheet(1, '7', undefined, 'xlsx', res), '资产负债表')
  assert.equal(wb.creator, COMPANY)
  assert.equal(t(grid[0]?.[1]), '资产项目')
  assert.equal(t(grid[0]?.[3]), '负债及权益项目')
  // 行1:货币资金(左) 对 应付账款(右)
  assert.equal(t(grid[1]?.[1]), '货币资金')
  assert.equal(grid[1]?.[2], 1000.5)
  assert.equal(t(grid[1]?.[3]), '应付账款')
  assert.equal(grid[1]?.[4], 1000)
  // 行2:应收账款(左) 对 负债和所有者权益总计(右)
  assert.equal(t(grid[2]?.[1]), '应收账款')
  assert.equal(grid[2]?.[2], 2000)
  assert.equal(t(grid[2]?.[3]), '负债和所有者权益总计')
  assert.equal(grid[2]?.[4], 3000.5)
  // 行3:资产总计(左),右列留空
  assert.equal(t(grid[3]?.[1]), '资产总计')
  assert.equal(grid[3]?.[2], 3000.5)
})

test('资产负债表 xlsx:compare 开启时左右两侧均带上期与差异列', async () => {
  const reports = {
    resolveSeq: async () => ({ seq: 202601, year: 2026, month: 1, periodId: 7 }),
    buildReport: async (_tid: number, _code: string, seq: number) => ({
      rows: [
        { rowKey: 'cash', rowName: '货币资金', indent: 1, bold: false, periodValue: seq === 202601 ? 1000 : 800, ytdValue: 0 },
        { rowKey: 'total_asset', rowName: '资产总计', indent: 0, bold: true, periodValue: seq === 202601 ? 1000 : 800, ytdValue: 0 },
        { rowKey: 'ap', rowName: '应付账款', indent: 1, bold: false, periodValue: seq === 202601 ? 600 : 500, ytdValue: 0 },
      ],
      balanceCheck: { balanced: true, asset: 1000, liabilityEquity: 1000 },
    }),
  }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid } = await exportGrid((res) => controller.balanceSheet(1, '7', 'yoy', 'xlsx', res), '资产负债表')
  assert.equal(t(grid[0]?.[3]), '上期余额')
  assert.equal(t(grid[0]?.[4]), '差异额')
  assert.equal(grid[1]?.[3], 800)
  assert.equal(grid[1]?.[4], 200)
})

test('利润表 xlsx:导出项目/本期金额/本年累计真实行', async () => {
  const reports = {
    resolveSeq: async () => ({ seq: 202602, year: 2026, month: 2, periodId: 8 }),
    buildReport: async () => ({
      rows: [
        { rowKey: 'revenue', rowName: '一、营业收入', indent: 0, bold: true, periodValue: 50000, ytdValue: 150000 },
        { rowKey: 'cogs', rowName: '减:营业成本', indent: 0, bold: false, periodValue: 20000, ytdValue: 60000 },
        { rowKey: 'net_profit', rowName: '四、净利润', indent: 0, bold: true, periodValue: 12000, ytdValue: 40000 },
      ],
      balanceCheck: null,
    }),
  }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid } = await exportGrid((res) => controller.income(1, '8', undefined, undefined, 'xlsx', res), '利润表')
  assert.equal(t(grid[0]?.[1]), '项目')
  assert.equal(t(grid[0]?.[2]), '本期金额')
  assert.equal(t(grid[0]?.[3]), '本年累计')
  assert.equal(t(grid[1]?.[1]), '一、营业收入')
  assert.equal(grid[1]?.[2], 50000)
  assert.equal(grid[1]?.[3], 150000)
  assert.equal(t(grid[2]?.[1]), '减:营业成本')
  assert.equal(grid[2]?.[2], 20000)
  assert.equal(grid[2]?.[3], 60000)
  assert.equal(t(grid[3]?.[1]), '四、净利润')
  assert.equal(grid[3]?.[2], 12000)
  assert.equal(grid[3]?.[3], 40000)
})

test('利润表 xlsx:compare 开启时导出与页面同源的对比列', async () => {
  const reports = {
    resolveSeq: async () => ({ seq: 202602, year: 2026, month: 2, periodId: 8 }),
    buildReport: async (_tid: number, _code: string, seq: number) => ({
      rows: [{ rowKey: 'revenue', rowName: '一、营业收入', indent: 0, bold: true, periodValue: seq === 202602 ? 50000 : 40000, ytdValue: 0 }],
      balanceCheck: null,
    }),
  }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid } = await exportGrid((res) => controller.income(1, '8', undefined, 'yoy', 'xlsx', res), '利润表')
  assert.equal(t(grid[0]?.[4]), '对比期')
  assert.equal(t(grid[0]?.[5]), '差异额')
  assert.equal(t(grid[0]?.[6]), '差异率')
  assert.equal(grid[1]?.[4], 40000)
  assert.equal(grid[1]?.[5], 10000)
  assert.equal(t(grid[1]?.[6]), '25.0%')
})

test('科目余额表 xlsx:导出 list 期初/本期/期末真实行与合计行', async () => {
  const list = [
    { subjectId: 1, code: '1001', name: '库存现金', category: 1, direction: 'D', openDebit: 100, openCredit: 0, debit: 300, credit: 50, ytdDebit: 300, ytdCredit: 50, closeDebit: 350, closeCredit: 0 },
    { subjectId: 2, code: '2202', name: '应付账款', category: 2, direction: 'C', openDebit: 0, openCredit: 400, debit: 100, credit: 200, ytdDebit: 100, ytdCredit: 200, closeDebit: 0, closeCredit: 500 },
  ]
  const totals = { openDebit: 100, openCredit: 400, debit: 400, credit: 250, closeDebit: 350, closeCredit: 500 }
  const reports = { balanceSummary: async () => ({ list, totals }) }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid } = await exportGrid((res) => controller.balanceSummary(1, 2026, 2, undefined, 'xlsx', res), '余额表')
  assert.equal(t(grid[0]?.[1]), '科目编码')
  assert.equal(t(grid[0]?.[2]), '科目名称')
  assert.equal(t(grid[0]?.[3]), '期初借方')
  assert.equal(t(grid[0]?.[5]), '本期借方')
  assert.equal(t(grid[0]?.[8]), '期末贷方')
  assert.equal(t(grid[1]?.[1]), '1001')
  assert.equal(t(grid[1]?.[2]), '库存现金')
  assert.equal(grid[1]?.[3], 100)
  assert.equal(grid[1]?.[6], 50)
  assert.equal(grid[1]?.[7], 350)
  assert.equal(t(grid[2]?.[1]), '2202')
  assert.equal(grid[2]?.[4], 400)
  assert.equal(grid[2]?.[8], 500)
  // 末行合计取自 totals
  const last = grid[grid.length - 1]
  assert.equal(t(last?.[1]), '合计')
  assert.equal(last?.[3], 100)
  assert.equal(last?.[5], 400)
  assert.equal(last?.[8], 500)
})

test('明细账 xlsx:导出期初余额、逐笔明细、本期合计与期末余额', async () => {
  const ledger = {
    subject: { id: 5, code: '1002', name: '银行存款', direction: 'D' },
    opening: { amount: 1000, side: '借' },
    lines: [
      { voucherId: 11, word: '记', no: 1, date: new Date(2026, 2, 5), summary: '收到货款', partnerName: '甲公司', debit: 500, credit: 0, direction: '借', balance: 1500, balanceSide: '借' },
      { voucherId: 12, word: '记', no: 2, date: new Date(2026, 2, 8), summary: '支付费用', partnerName: null, debit: 0, credit: 300, direction: '贷', balance: 1200, balanceSide: '借' },
    ],
    totals: { debit: 500, credit: 300 },
    closing: { amount: 1200, side: '借' },
  }
  const reports = { detailLedger: async () => ledger }
  const controller = new ReportController(reports as any, {} as any, prisma)
  const { grid } = await exportGrid((res) => controller.detailLedger(1, 5, 2026, 3, 3, 'xlsx', res), '明细账')
  // 期初余额行
  assert.equal(t(grid[1]?.[3]), '期初余额')
  assert.equal(grid[1]?.[7], 1000)
  assert.equal(t(grid[1]?.[6]), '借')
  // 逐笔明细行(日期为本地 YYYY-MM-DD,凭证号为 word-no)
  assert.equal(t(grid[2]?.[1]), '2026-03-05')
  assert.equal(t(grid[2]?.[2]), '记-1')
  assert.equal(t(grid[2]?.[3]), '收到货款')
  assert.equal(grid[2]?.[4], 500)
  assert.equal(grid[2]?.[7], 1500)
  assert.equal(t(grid[3]?.[1]), '2026-03-08')
  assert.equal(t(grid[3]?.[2]), '记-2')
  assert.equal(grid[3]?.[5], 300)
  assert.equal(grid[3]?.[7], 1200)
  // 本期合计行与期末余额行
  const total = grid[grid.length - 2]
  const close = grid[grid.length - 1]
  assert.equal(t(total?.[3]), '本期合计')
  assert.equal(total?.[4], 500)
  assert.equal(total?.[5], 300)
  assert.equal(t(close?.[3]), '期末余额')
  assert.equal(close?.[7], 1200)
})
