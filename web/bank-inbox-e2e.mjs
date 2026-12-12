// 银行收件箱真实端到端:唯一候选预览不落库,人工确认后落库,重复导入去重。
import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5199'
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const OUT = fileURLToPath(new URL('../docs/screenshots/', import.meta.url))
mkdirSync(OUT, { recursive: true })
let passed = 0
const failures = []
const check = (name, ok, detail = '') => {
  if (ok) { passed++; console.log(`  ✅ ${name}`) }
  else { failures.push(name); console.log(`  ❌ ${name} ${detail}`) }
}
async function raw(path, options = {}) {
  const res = await fetch(`${API}${path}`, options)
  const json = await res.json().catch(() => ({}))
  return { status: res.status, ...json }
}
async function api(path, options = {}) {
  const result = await raw(path, options)
  if (result.code !== 0) throw new Error(`${path}: ${result.message || result.status}`)
  return result.data
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const login = await post('/auth/login', { username: 'admin', password: 'Admin@123' })
const authHeaders = { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' }
const get = (path) => api(path, { headers: authHeaders })
const postAuth = (path, body) => api(path, { method: 'POST', headers: authHeaders, body: JSON.stringify(body) })

const journals = await get('/fund/journals?accountId=1&pageSize=200')
const existing = await get('/fund/statements?accountId=1')
const occupied = new Set(existing.filter((line) => line.matchedEntryId).map((line) => line.matchedEntryId))
const counts = new Map()
for (const row of journals.list) {
  const key = `${row.direction}|${row.amount}`
  counts.set(key, (counts.get(key) || 0) + 1)
}
const candidates = journals.list.filter((row) => !occupied.has(row.id) && counts.get(`${row.direction}|${row.amount}`) === 1)
if (!candidates.length) throw new Error('隔离账套没有可用于唯一候选验收的未占用分录')

let selected
let importedRow
for (const candidate of candidates.slice(0, 5)) {
  const memo = `E2E-银行唯一候选-${Date.now()}-${candidate.id}`
  const csv = `日期,金额,摘要\n${candidate.date.slice(0, 10)},${candidate.direction === '收' ? candidate.amount : -candidate.amount},"${memo}"`
  await postAuth('/fund/statements/import', { accountId: 1, csv })
  const preview = await postAuth('/fund/reconciliations/match-preview', { accountId: 1 })
  const row = preview.list.find((item) => item.memo === memo)
  if (row?.status === 'suggested') { selected = { candidate, preview, row, csv, memo }; break }
}
if (!selected) throw new Error('未能构造唯一匹配候选')
const afterPreview = await get('/fund/statements?accountId=1')
importedRow = afterPreview.find((line) => line.memo === selected.memo)
check('预览接口不落库', importedRow && importedRow.matchedEntryId === null, JSON.stringify(importedRow))
check('金额方向日期形成唯一建议', selected.row.suggestedEntryId === selected.candidate.id, JSON.stringify(selected.row))

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], defaultViewport: { width: 1440, height: 900 } })
const runtimeErrors = []
try {
  const page = await browser.newPage()
  page.on('pageerror', (error) => runtimeErrors.push(error.message))
  await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
  }, login)
  await page.goto(`${WEB}/fund`, { waitUntil: 'networkidle2' })
  await page.evaluate(() => [...document.querySelectorAll('.el-tabs__item')].find((el) => el.textContent?.includes('银行对账'))?.click())
  await page.waitForSelector('.recon-body', { visible: true })
  await new Promise((resolve) => setTimeout(resolve, 1000))
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((el) => el.textContent?.includes('匹配预览')))
  await page.evaluate(() => [...document.querySelectorAll('button')].find((el) => el.textContent?.includes('匹配预览'))?.click())
  await page.waitForFunction((memo) => document.body.textContent?.includes(memo), { timeout: 15000 }, selected.memo)
  await page.waitForFunction((memo) => [...document.querySelectorAll('tr')].some((row) => row.textContent?.includes(memo) && row.querySelector('.confirm-match')), { timeout: 10000 }, selected.memo)
  const hasConfirm = await page.evaluate((memo) => {
    const rows = [...document.querySelectorAll('tr')]
    return rows.some((row) => row.textContent?.includes(memo) && row.querySelector('.confirm-match'))
  }, selected.memo)
  check('资金页展示唯一候选和确认按钮', hasConfirm)
  await page.screenshot({ path: `${OUT}bank-preview-desktop.png`, fullPage: false })
  await page.evaluate((memo) => {
    const row = [...document.querySelectorAll('tr')].find((item) => item.textContent?.includes(memo) && item.querySelector('.confirm-match'))
    row?.querySelector('.confirm-match')?.click()
  }, selected.memo)
  await page.waitForSelector('.el-message-box', { visible: true })
  await page.evaluate(() => [...document.querySelectorAll('.el-message-box__btns button')].find((el) => el.textContent?.includes('确定'))?.click())
  let confirmed
  for (let i = 0; i < 30; i += 1) {
    const lines = await get('/fund/statements?accountId=1')
    confirmed = lines.find((line) => line.id === importedRow.id)
    if (confirmed?.matchedEntryId === selected.candidate.id) break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  check('点击确认后真实流水与候选分录一对一勾兑', confirmed?.matchedEntryId === selected.candidate.id, JSON.stringify(confirmed))

  const duplicate = await postAuth('/fund/statements/import', { accountId: 1, csv: selected.csv })
  check('重复导入不新增且返回跳过计数', duplicate.imported === 0 && duplicate.duplicates === 1, JSON.stringify(duplicate))

  const otherMemo = `${selected.memo}-占用检查`
  const otherCsv = selected.csv.replace(selected.memo, otherMemo)
  await postAuth('/fund/statements/import', { accountId: 1, csv: otherCsv })
  const otherLines = await get('/fund/statements?accountId=1')
  const other = otherLines.find((line) => line.memo === otherMemo)
  const rejected = await raw('/fund/reconciliations/manual-match', { method: 'POST', headers: authHeaders, body: JSON.stringify({ lineId: other.id, entryId: selected.candidate.id }) })
  check('已占用分录不能再次确认给其他流水', rejected.code !== 0, JSON.stringify(rejected))

  await page.setViewport({ width: 375, height: 812 })
  await page.evaluate(() => [...document.querySelectorAll('button')].find((el) => el.textContent?.includes('匹配预览'))?.click())
  await new Promise((resolve) => setTimeout(resolve, 700))
  const mobile = await page.evaluate(() => {
    const cards = document.querySelector('.mobile-match-list')
    const table = document.querySelector('.desktop-match-table')
    return {
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      cardsVisible: cards ? getComputedStyle(cards).display !== 'none' : false,
      tableHidden: table ? getComputedStyle(table).display === 'none' : false,
    }
  })
  check('375px预览页无整页横向溢出', mobile.scrollWidth <= mobile.viewport, JSON.stringify(mobile))
  check('375px使用完整流水卡片而非固定列桌面表格', mobile.cardsVisible && mobile.tableHidden, JSON.stringify(mobile))
  const dialogLayout = await page.evaluate(() => {
    const dialog = document.querySelector('.el-dialog')
    const cards = [...document.querySelectorAll('.mobile-match-card')]
    const buttons = [...document.querySelectorAll('.mobile-match-card .confirm-match')]
    const rect = dialog?.getBoundingClientRect()
    return {
      dialogScroll: dialog ? dialog.scrollWidth : -1,
      dialogClient: dialog ? dialog.clientWidth : -1,
      dialogWidth: rect ? Math.round(rect.width) : -1,
      cardCount: cards.length,
      buttonsReachable: buttons.length > 0 && buttons.every((b) => {
        const r = b.getBoundingClientRect()
        return r.width > 40 && r.height > 30 && r.left >= 0 && r.right <= innerWidth + 1
      }),
    }
  })
  check('预览弹窗内部无横向溢出', dialogLayout.dialogScroll <= dialogLayout.dialogClient + 1, JSON.stringify(dialogLayout))
  check('移动卡片确认按钮可达且有可点击尺寸', dialogLayout.buttonsReachable, JSON.stringify(dialogLayout))
  await page.screenshot({ path: `${OUT}bank-preview-mobile.png`, fullPage: false })
  check('页面无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n银行收件箱端到端结果:${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(failures.join(' | ')); process.exit(1) }
console.log('✅ 银行收件箱端到端通过')
process.exit(0)
