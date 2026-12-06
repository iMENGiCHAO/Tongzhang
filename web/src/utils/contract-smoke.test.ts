import test from 'node:test'
import assert from 'node:assert/strict'
import client from '../api/client'
import { getCurrentParams, updateCurrentParams } from '../api/modules'
import { Adapters } from './api-adapter'
import { fmtMoney } from './format'
import { invoicePartnerText } from './invoice-display'

/* ============================================================
 * A18:client 只解包一次
 * ========================================================== */
test('A18 契约:响应拦截器只剥一层 {code,message,data}', async () => {
  const handlers = (client.interceptors.response as unknown as { handlers: { fulfilled: (r: unknown) => unknown }[] }).handlers
  const fulfilled = handlers[0].fulfilled
  const out = await fulfilled({
    data: { code: 0, message: 'ok', data: { gmExpenseThreshold: 12000 } },
    headers: {},
    status: 200,
    config: {},
  })
  assert.deepEqual(out, { gmExpenseThreshold: 12000 })
  // 即使业务体本身还有一层 code/data,也只剥最外一层
  const nested = await fulfilled({
    data: { code: 0, message: 'ok', data: { code: 0, data: 1 } },
    headers: {},
    status: 200,
    config: {},
  })
  assert.deepEqual(nested, { code: 0, data: 1 })
})

/* ============================================================
 * A17:系统参数页读不到真实值(二次解包)
 * ========================================================== */
test('A17 契约:系统参数接口返回的真实值可被页面直接读到', async () => {
  const originalGet = client.get
  const originalPut = client.put
  ;(client as unknown as { get: unknown }).get = async () => ({ gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
  ;(client as unknown as { put: unknown }).put = async () => ({ gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
  try {
    const p = await getCurrentParams()
    assert.deepEqual(p, { gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
    const saved = await updateCurrentParams({ gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
    assert.deepEqual(saved, { gmExpenseThreshold: 12000, defaultTaxRate: 0.09 })
  } finally {
    ;(client as unknown as { get: unknown }).get = originalGet
    ;(client as unknown as { put: unknown }).put = originalPut
  }
})

/* ============================================================
 * A15:发票台账「对方单位」全显示 -
 * ========================================================== */
test('A15 契约:后端发票返回 partner 对象 → 页面「对方单位」渲染后端名称', () => {
  // 后端真实返回(invoice.service.ts list() include: { partner: { select: { code, name } } })
  const backendRow = {
    id: 12,
    io: 1,
    invoiceNo: '04412026',
    title: '技术服务费',
    partner: { code: 'C002', name: '上海云端数据有限公司' },
    amount: '120000.00',
    taxAmount: '15600.00',
    total: '135600.00',
    date: '2026-03-18',
    status: 1,
  }
  const res = Adapters.invoiceList({ total: 1, page: 1, pageSize: 20, list: [backendRow] })
  const row = res.list[0]
  // 适配层保留后端原字段名(partner 仍是对象,不是被压扁的字符串)
  assert.deepEqual(row.partner, { code: 'C002', name: '上海云端数据有限公司' })
  // 页面渲染(InvoiceLedger.vue 用 invoicePartnerText(row))
  assert.equal(invoicePartnerText(row), '上海云端数据有限公司')
  // 回归:旧实现把 partner 压成字符串 → 页面读到 undefined → 显示 '-'
  assert.notEqual(invoicePartnerText(row), '-')
})

test('A15 契约:无往来单位时页面回落到单据标题,再回落到 -', () => {
  const res = Adapters.invoiceList({
    total: 1,
    page: 1,
    pageSize: 20,
    list: [{ id: 13, io: 2, invoiceNo: 'X', title: '办公用品', partner: null, amount: '1.00' }],
  })
  assert.equal(invoicePartnerText(res.list[0]), '办公用品')
  const res2 = Adapters.invoiceList({
    total: 1,
    page: 1,
    pageSize: 20,
    list: [{ id: 14, io: 2, invoiceNo: 'X', title: '', partner: null, amount: '1.00' }],
  })
  assert.equal(invoicePartnerText(res2.list[0]), '-')
})

/* ============================================================
 * A16:发票页 VAT 三张统计卡恒为 0.00
 * ========================================================== */
test('A16 契约:后端增值税汇总返回原字段名 → 页面三张统计卡显示真实税额', () => {
  // 后端真实返回(invoice.service.ts vatSummary)
  const backend = {
    year: 2026,
    salesAmount: 350000,
    salesTax: 45500,
    purchaseAmount: 150000,
    purchaseTax: 19500,
    payableVat: 26000,
  }
  const vat = Adapters.vatSummary(backend)
  assert.equal(vat.salesTax, 45500)
  assert.equal(vat.purchaseTax, 19500)
  assert.equal(vat.payableVat, 26000)
  // 页面渲染(InvoiceLedger.vue 统计卡用 fmtMoney(vat.xxx))
  assert.equal(fmtMoney(vat.salesTax), '45,500.00')
  assert.equal(fmtMoney(vat.purchaseTax), '19,500.00')
  assert.equal(fmtMoney(vat.payableVat), '26,000.00')
})

test('A16 契约:VAT 统计适配后仍保留后端原字段名(派生字段另起名)', () => {
  const vat = Adapters.vatSummary({ year: 2026, salesTax: 45500, purchaseTax: 19500, payableVat: 26000 })
  assert.equal(vat.outputTax, 45500)
  assert.equal(vat.inputTax, 19500)
  assert.equal(vat.netPayableVat, 26000)
})
