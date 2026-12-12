import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMatchPreview } from './bank-reconciliation'

const line = (id: number, amount: number, date = '2026-02-10') => ({ id, amount, date: new Date(`${date}T00:00:00.000Z`), memo: `流水${id}` })
const journal = (id: number, amount: number, direction: '收' | '付', date = '2026-02-10') => ({ id, amount, direction, date: new Date(`${date}T00:00:00.000Z`), summary: `分录${id}`, voucherWord: '记', voucherNo: id })

test('同额同向且3天内只有唯一候选才形成建议', () => {
  const out = buildMatchPreview([line(1, 100)], [journal(11, 100, '收', '2026-02-12')])
  assert.equal(out[0].status, 'suggested')
  assert.equal(out[0].suggestedEntryId, 11)
})

test('同额反方向不得匹配', () => {
  const out = buildMatchPreview([line(1, 100)], [journal(11, 100, '付')])
  assert.equal(out[0].status, 'unmatched')
  assert.equal(out[0].suggestedEntryId, null)
})

test('日期超过3天不得匹配', () => {
  const out = buildMatchPreview([line(1, -100, '2026-02-10')], [journal(11, 100, '付', '2026-02-14')])
  assert.equal(out[0].status, 'unmatched')
})

test('多个候选必须标记歧义而不是自动选第一笔', () => {
  const out = buildMatchPreview([line(1, 100)], [journal(11, 100, '收'), journal(12, 100, '收')])
  assert.equal(out[0].status, 'ambiguous')
  assert.equal(out[0].candidates.length, 2)
  assert.equal(out[0].suggestedEntryId, null)
})

test('同一分录不能被两条流水重复占用', () => {
  const out = buildMatchPreview([line(1, 100), line(2, 100)], [journal(11, 100, '收')])
  assert.equal(out[0].suggestedEntryId, 11)
  assert.equal(out[1].suggestedEntryId, null)
})

test('已被其他流水占用的分录不得进入候选', () => {
  const out = buildMatchPreview([line(1, 100)], [journal(11, 100, '收')], new Set([11]))
  assert.equal(out[0].status, 'unmatched')
})

test('金额必须按分精确一致', () => {
  const out = buildMatchPreview([line(1, 100.01)], [journal(11, 100, '收')])
  assert.equal(out[0].status, 'unmatched')
})
