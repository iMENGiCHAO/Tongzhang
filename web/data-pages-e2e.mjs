// 核心数据页面：真实隔离账套契约与默认期间
import puppeteer from 'puppeteer-core'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin@123' }) })).json()
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], defaultViewport: { width: 1440, height: 900 } })
let passed = 0
const failures = []
function check(name, ok, detail = '') { if (ok) { passed++; console.log(`  ✅ ${name}`) } else { failures.push(name); console.log(`  ❌ ${name} — ${detail}`) } }
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(WEB, { waitUntil: 'domcontentloaded' })
  await page.evaluate(p => {
    localStorage.setItem('fm_token', p.accessToken)
    localStorage.setItem('fm_refresh', p.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(p.user))
    localStorage.setItem('fm_tenants', JSON.stringify(p.tenants))
    localStorage.setItem('fm_tenant_id', String(p.currentTenantId))
  }, login.data)
  await page.goto(`${WEB}/reports/income`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.is-table')?.textContent?.includes('营业收入') && document.querySelector('.is-table')?.textContent?.includes('150,000.00'))
  const income = await page.$eval('.is-table', el => el.textContent || '')
  check('利润表显示本期和年累计真实金额', income.includes('150,000.00') && income.includes('350,000.00'), income.slice(0, 350))
  await page.goto(`${WEB}/init-balances`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.init-table')?.textContent?.includes('库存现金'))
  const initial = await page.$eval('.init-table', el => el.textContent || '')
  check('期初余额显示真实金额和辅助核算', initial.includes('库存现金') && !/^\s*$/.test(initial), initial.slice(0, 300))
  await page.goto(`${WEB}/arap`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.arap-table .el-table__row', { visible: true })
  await page.evaluate(() => [...document.querySelectorAll('.el-tabs__item')].find(el => el.textContent?.includes('账龄分析'))?.click())
  await page.waitForSelector('.aging-toolbar', { visible: true })
  await page.waitForSelector('.aging-table .el-table__row', { visible: true })
  const aging = await page.$eval('.arap-page', el => el.textContent || '')
  check('账龄分析显示真实往来单位', await page.$$eval('.aging-table .el-table__row', rows => rows.length > 0 && rows.every(row => (row.textContent || '').trim().length > 10)), aging.slice(-500))
  await page.goto(`${WEB}/reports/balance-summary`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bs-page')
  const summary = await page.$eval('.bs-page', el => el.textContent || '')
  check('余额表默认当前开启会计期间', summary.includes('2026 年 2 月'), summary.slice(0, 250))
  check('核心数据页无运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally { await browser.close() }
console.log(`核心数据页回归：${passed}/${passed + failures.length}`)
if (failures.length) { console.error(failures.join(' | ')); process.exit(1) }
process.exit(0)
