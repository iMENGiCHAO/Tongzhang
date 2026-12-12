/**
 * 生成 1 万行凭证导入 xlsx 样本(容量验收用),默认写到 /tmp。
 * 只做测试数据,不写入仓库。
 *
 * 用法: node scripts/capacity-import-fixture.mjs --rows 10000 --out /tmp/tz-import-10000.xlsx
 */
import ExcelJS from 'exceljs'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const rows = Number(arg('rows', '10000'))
const out = arg('out', '/tmp/tz-import-10000.xlsx')
// 必须使用目标库里真实存在的末级科目编码,否则整张凭证会被拒绝
const subjectCodes = (arg('subjects', '1001,100201,1122,1403,1601,2202') || '').split(',')
// 必须使用目标库里真实存在的往来单位名,否则服务端会按「往来单位不存在」拒绝整张凭证
const partnerNames = ['华辰科技股份有限公司', '蓝海贸易(集团)有限公司', '恒信机械设备有限公司', '锦绣办公用品经营部']
if (!Number.isInteger(rows) || rows < 1) throw new Error('--rows 须为正整数')

const wb = new ExcelJS.Workbook()
const ws = wb.addWorksheet('凭证导入')
ws.addRow(['日期', '摘要', '科目编码', '借方金额', '贷方金额', '往来单位', '部门'])

const startedAt = Date.now()
// 每 2 行组成一张凭证:第一行借方、第二行贷方(日期留空表示同一张)
const vouchers = Math.floor(rows / 2)
for (let v = 0; v < vouchers; v += 1) {
  const day = (v % 28) + 1
  const date = `2026-03-${String(day).padStart(2, '0')}`
  const amount = ((v * 37) % 9000) + 100
  const debitSubject = subjectCodes[v % subjectCodes.length]
  const creditSubject = subjectCodes[(v + 3) % subjectCodes.length]
  const partner = partnerNames[v % partnerNames.length]
  ws.addRow([date, `批量导入样本 #${v + 1}`, debitSubject, amount, '', partner, ''])
  ws.addRow(['', '', creditSubject, '', amount, partner, ''])
}

await wb.xlsx.writeFile(out)
const { statSync } = await import('node:fs')
const size = statSync(out).size
console.log(`已生成 ${out}:${vouchers} 张凭证 / ${vouchers * 2} 行,${(size / 1024 / 1024).toFixed(2)} MB,耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
if (size > 5 * 1024 * 1024) {
  console.error('警告:文件超过 5MB 导入上限,服务端会拒绝')
  process.exit(2)
}