import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const MAIN_LAYOUT = fileURLToPath(new URL('../layout/MainLayout.vue', import.meta.url))
const STYLE_CSS = fileURLToPath(new URL('../style.css', import.meta.url))
const VOUCHER_LIST = fileURLToPath(new URL('../views/voucher/VoucherList.vue', import.meta.url))

test('A19 移动端:主内容区必须自己做横向滚动,宽表不能撑破整页', () => {
  const src = readFileSync(MAIN_LAYOUT, 'utf8')
  assert.match(src, /\.main\s*\{[^}]*overflow:\s*auto/s)
})

test('A19 移动端:宽表自己裁剪+限宽,不会把整页撑宽', () => {
  const css = readFileSync(STYLE_CSS, 'utf8')
  const block = css.slice(css.indexOf('/* 表格 */'), css.indexOf('/* 表格 */') + 400)
  assert.match(block, /\.el-table\s*\{[^}]*max-width:\s*100%/s)
  assert.match(block, /\.el-table\s*\{[^}]*overflow:\s*hidden/s)
})

test('A20 凭证列表:先加载期间再加载列表,首屏请求必须带 periodId', () => {
  const src = readFileSync(VOUCHER_LIST, 'utf8')
  const mounted = src.slice(src.indexOf('onMounted('), src.indexOf('onMounted(') + 200)
  const p = mounted.indexOf('loadPeriods()')
  const l = mounted.indexOf('loadList()')
  assert.ok(p >= 0 && l >= 0, 'onMounted 必须同时加载期间和列表')
  assert.ok(p < l, '必须先 loadPeriods 再 loadList')
  assert.match(mounted, /await\s+loadPeriods\(\)/)
  assert.match(mounted, /await\s+loadList\(\)/)
})

test('A20 凭证列表:重置筛选后要重新选默认期间,不能丢 periodId', () => {
  const src = readFileSync(VOUCHER_LIST, 'utf8')
  const start = src.indexOf('function reset()')
  const body = src.slice(start, start + 600)
  assert.match(body, /loadPeriods\(\)/)
})

test('A21 凭证列表:列表接口失败必须保留错误信息并提供重试入口', () => {
  const src = readFileSync(VOUCHER_LIST, 'utf8')
  assert.match(src, /listError/)
  assert.match(src, /重试/)
})