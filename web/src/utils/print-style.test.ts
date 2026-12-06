import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const STYLE_CSS = fileURLToPath(new URL('../style.css', import.meta.url))

function printBlock(src: string): string {
  const idx = src.indexOf('@media print')
  assert.ok(idx >= 0, 'style.css 必须有 @media print 块')
  let depth = 0
  let end = idx
  for (let i = idx; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) { end = i; break }
    }
  }
  return src.slice(idx, end + 1)
}

test('A11 打印样式:分页控件不打印', () => {
  const block = printBlock(readFileSync(STYLE_CSS, 'utf8'))
  assert.match(block, /\.pager[^{]*\{[^}]*display:\s*none\s*!important/s)
  assert.match(block, /\.el-pagination[^{]*\{[^}]*display:\s*none\s*!important/s)
})

test('A11 打印样式:宽表不横向裁切,固定列不再 sticky 错位', () => {
  const block = printBlock(readFileSync(STYLE_CSS, 'utf8'))
  assert.match(block, /\.el-table__body-wrapper[^{]*\{[^}]*overflow:\s*visible\s*!important/s)
  assert.match(block, /\.el-table__header-wrapper[^{]*\{[^}]*overflow:\s*visible\s*!important/s)
  assert.match(block, /\.el-table-fixed-column--right[^{]*\{[^}]*position:\s*static\s*!important/s)
})
