import test from 'node:test'
import assert from 'node:assert/strict'
import { Adapters } from './api-adapter'

test('利润表保留后端原始金额字段', () => {
  const result = Adapters.reportIncome({
    rows: [{ rowKey: 'revenue', rowName: '主营业务收入', periodValue: 150000, ytdValue: 350000, bold: false }],
  })
  assert.equal(result.rows[0].periodValue, 150000)
  assert.equal(result.rows[0].ytdValue, 350000)
  assert.equal(result.rows[0].rowName, '主营业务收入')
})

test('期初余额保留list并按方向金额和往来单位预填', () => {
  const result = Adapters.initialBalances({
    list: [{
      subjectId: 11, code: '1122', name: '应收账款', category: 1, direction: 'D', assist: { partner: true },
      balances: [{ direction: 'D', amount: '1234.50', partnerId: 88 }],
    }],
    totalDebit: '1234.50', totalCredit: '1234.50', balanced: true,
  })
  assert.equal(result.list.length, 1)
  assert.equal(result.list[0].balances[0].direction, 'D')
  assert.equal(result.list[0].balances[0].amount, 1234.5)
  assert.equal(result.list[0].balances[0].partnerId, 88)
  assert.equal(result.list[0]._debit, 1234.5)
  assert.equal(result.list[0]._credit, 0)
})

test('账龄分析保留原始列表并同时提供汇总', () => {
  const result = Adapters.arapAging({
    list: [{ partnerId: 1, partnerName: '客户A', type: 1, b0_30: 100, b31_60: 50, b61_90: 0, b90p: 0, total: 150 }],
  })
  assert.equal(result.list.length, 1)
  assert.equal(result.list[0].partnerName, '客户A')
  assert.equal(result.buckets[0].receivable, 100)
  assert.equal(result.buckets[1].receivable, 50)
})

test('报销审批明细保留备注和发票合计', () => {
  const result = Adapters.claimDetail({
    id: 1, title: '差旅报销', items: [{ id: 9, expenseType: '差旅费', amount: 200, invoiceCount: 2, invoiceTotal: 198.5, remark: '北京出差住宿' }],
  })
  assert.equal(result.items[0].remark, '北京出差住宿')
  assert.equal(result.items[0].invoiceTotal, 198.5)
})
