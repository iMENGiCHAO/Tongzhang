// 工资页：动态期间、响应式、移动编辑、金额校验与失败恢复
import puppeteer from 'puppeteer-core'
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
let passed = 0
const failures = []
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ✅ ${name}`) }
  else { failures.push(name); console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`) }
}
const login = await (await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
})).json()
if (!login.data?.accessToken) throw new Error(`登录失败：${JSON.stringify(login)}`)
const periods = [
  { id: 1, year: 2026, month: 1, status: 2 },
  { id: 2, year: 2026, month: 2, status: 1 },
  { id: 3, year: 2026, month: 3, status: 0 },
]
const batchFor = (year, month) => ({
  id: month, tenantId: 1, year, month, status: 1,
  items: [
    { employeeId: 11, employee: { name: '王五', code: 'E001' }, gross: 5000, socialIns: 500, tax: 100, otherDed: 50, net: 4350 },
    { employeeId: 12, employee: { name: '张三', code: 'E002' }, gross: 6000, socialIns: 600, tax: 200, otherDed: 0, net: 5200 },
  ],
})
let failReport = false
let failPeriods = false
let savedPayload = null
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1440, height: 900 },
})
try {
  const page = await browser.newPage()
  const runtimeErrors = []
  page.on('pageerror', (error) => runtimeErrors.push(error.stack || error.message || String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('status of 500')) runtimeErrors.push(message.text())
  })
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    const url = new URL(request.url())
    const path = url.pathname
    const json = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (path === '/api/v1/periods') {
      if (failPeriods) return json({ code: 500, message: '模拟期间失败' }, 500)
      return json({ code: 0, data: { list: periods, tenantStatus: 1, startYear: 2026, startMonth: 1 } })
    }
    if (path === '/api/v1/payrolls' && request.method() === 'GET') {
      const year = Number(url.searchParams.get('year'))
      const month = Number(url.searchParams.get('month'))
      if (failReport) return json({ code: 500, message: '模拟工资加载失败' }, 500)
      return json({ code: 0, data: batchFor(year, month) })
    }
    if (path === '/api/v1/payrolls/2/items' && request.method() === 'POST') {
      savedPayload = request.postData() ? JSON.parse(request.postData()) : null
      return json({ code: 0, data: { ok: true } })
    }
    await request.continue()
  })
  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
    localStorage.setItem('fm_theme', 'light')
  }, login.data)

  for (const width of [1440, 768, 375]) {
    await page.setViewport({ width, height: 900 })
    await page.goto(`${WEB}/payrolls`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.querySelector('.payroll-page')?.textContent?.includes('王五'))
    const layout = await page.evaluate(() => ({
      viewport: innerWidth,
      docWidth: document.documentElement.scrollWidth,
      mainWidth: document.querySelector('.main')?.scrollWidth || 0,
      mainClient: document.querySelector('.main')?.clientWidth || 0,
      titleWidth: document.querySelector('.page-header-text')?.getBoundingClientRect().width || 0,
      yearWidth: document.querySelector('.payroll-year')?.getBoundingClientRect().width || 0,
      mobileCards: document.querySelectorAll('.payroll-mobile-card').length,
      desktopVisible: !!document.querySelector('.payroll-table')?.offsetParent,
    }))
    check(`${width}px 工资页无整页横向溢出`, layout.docWidth <= layout.viewport && layout.mainWidth <= layout.mainClient, JSON.stringify(layout))
    check(`${width}px 页头和年度控件不被压缩`, layout.titleWidth >= 200 && layout.yearWidth >= 80, JSON.stringify(layout))
    if (width === 375) {
      check('375px 使用完整可编辑工资卡片', layout.mobileCards === 2 && !layout.desktopVisible, JSON.stringify(layout))
    }
  }

  const initialPeriod = await page.$eval('.payroll-page', (element) => ({
    text: element.textContent || '',
    monthText: document.querySelector('.payroll-month')?.textContent || '',
  }))
  check('默认期间取当前开启月份而非写死一月', initialPeriod.monthText.includes('2 月') && !initialPeriod.monthText.includes('1 月'), JSON.stringify(initialPeriod))

  async function replaceInput(selector, value) {
    await page.$eval(selector, (element) => { element.focus(); element.select() })
    await page.type(selector, value)
  }
  await replaceInput('#payroll-employee-11 .gross-input input', '100')
  await replaceInput('#payroll-employee-11 .social-input input', '5000')
  check('实发为负时显示校验并禁止保存', await page.$eval('#payroll-employee-11', (element) => element.textContent?.includes('实发不能为负') || false) && await page.$eval('.save-payroll', (element) => element.disabled))
  await replaceInput('#payroll-employee-11 .gross-input input', '5000')
  await replaceInput('#payroll-employee-11 .social-input input', '500')
  await replaceInput('#payroll-employee-11 .tax-input input', '100')
  await replaceInput('#payroll-employee-11 .other-input input', '50')
  check('移动编辑实时重算实发和合计', await page.$eval('.payroll-page', (element) => element.textContent?.includes('4,350.00') && element.textContent?.includes('9,550.00') || false))
  await page.click('.save-payroll')
  await page.waitForFunction(() => document.querySelector('.payroll-page')?.textContent?.includes('工资单已保存') || false, { timeout: 3000 }).catch(() => {})
  check('保存提交同一工资行模型', savedPayload?.items?.[0]?.employeeId === 11 && savedPayload.items[0].gross === 5000 && savedPayload.items[0].socialIns === 500 && savedPayload.items[0].tax === 100 && savedPayload.items[0].otherDed === 50, JSON.stringify(savedPayload))

  failReport = true
  await page.click('.payroll-refresh')
  await page.waitForFunction(() => document.querySelector('.payroll-page')?.textContent?.includes('已保留上次成功数据'), { timeout: 4000 }).catch(() => {})
  check('同期间刷新失败保留工资并可重试', await page.$eval('.payroll-page', (element) => element.textContent?.includes('王五') && !!element.querySelector('.payroll-retry')))
  failReport = false
  await page.click('.payroll-retry')
  await page.waitForFunction(() => !document.querySelector('.payroll-error'), { timeout: 4000 }).catch(() => {})
  check('重试后清除错误并恢复', await page.$eval('.payroll-page', (element) => !element.textContent?.includes('已保留上次成功数据')))

  failPeriods = true
  await page.goto(`${WEB}/payrolls`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.payroll-retry', { visible: true })
  failPeriods = false
  await page.click('.payroll-retry')
  await page.waitForFunction(() => document.querySelector('.payroll-page')?.textContent?.includes('王五'), { timeout: 4000 }).catch(() => {})
  check('期间列表失败后重试可初始化工资页', await page.$eval('.payroll-page', (element) => element.textContent?.includes('王五') || false))
  check('工资页无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n工资页回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(`❌ 失败项：${failures.join(' | ')}`); process.exit(1) }
console.log('✅ 工资页响应式、编辑与恢复通过')
process.exit(0)
