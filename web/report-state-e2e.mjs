// 资产负债表状态机：成功、业务空态、失败保留、无权限、未选期间与打印上下文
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
const periods = [{ id: 1, year: 2026, month: 1, status: 2 }, { id: 2, year: 2026, month: 2, status: 1 }]
const rowsFor = (periodId, suffix = '') => ({
  rows: [
    { rowKey: 'cash', rowName: `货币资金${suffix}`, periodValue: 1000, indent: 1 },
    { rowKey: 'total_asset', rowName: '资产总计', periodValue: 1000, bold: true },
    { rowKey: 'loan', rowName: '短期借款', periodValue: 400, indent: 1 },
    { rowKey: 'equity', rowName: '未分配利润', periodValue: 600, indent: 1 },
  ],
  balanceCheck: { asset: 1000, liabilityEquity: 1000, balanced: true },
})
let scenario = { kind: 'success', payload: rowsFor(2) }
let periodFailure = false
const reportRequests = []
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
    if (message.type() === 'error' && !/status of (500|403)/.test(message.text())) runtimeErrors.push(message.text())
  })
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/periods') {
      if (periodFailure) {
        await request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 500, message: '模拟期间列表失败' }) })
        return
      }
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data: { list: periods, tenantStatus: 1, startYear: 2026, startMonth: 1 } }) })
      return
    }
    if (url.pathname === '/api/v1/reports/balance-sheet') {
      reportRequests.push(url.searchParams.toString())
      if (scenario.kind === 'failure' || scenario.kind === 'permission') {
        const status = scenario.kind === 'permission' ? 403 : 500
        await request.respond({ status, contentType: 'application/json', body: JSON.stringify({ code: status, message: scenario.kind === 'permission' ? '无权限' : '模拟报表失败' }) })
      } else {
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data: scenario.payload }) })
      }
      return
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
  }, login.data)
  await page.goto(`${WEB}/reports/balance-sheet`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金'))
  check('默认期间展示真实报表与试算平衡', await page.$eval('.bs-page', (element) => element.textContent?.includes('2026 年 2 月') && element.textContent?.includes('试算平衡') || false))

  async function selectPeriod(label) {
    await page.waitForFunction(() => document.querySelector('.period-select')?.textContent?.includes('2026-'), { timeout: 5000 })
    const current = await page.$eval('.period-select', (element) => element.textContent || '')
    if (current.includes(label)) {
      await page.click('.report-refresh')
      await settle()
      return
    }
    await page.click('.period-select')
    await page.waitForFunction((text) => [...document.querySelectorAll('.el-select-dropdown__item')].some((item) => item.offsetParent !== null && item.textContent?.includes(text)), {}, label)
    await page.evaluate((text) => {
      const option = [...document.querySelectorAll('.el-select-dropdown__item')].find((item) => item.offsetParent !== null && item.textContent?.includes(text))
      option?.click()
    }, label)
    await page.waitForFunction((text) => document.querySelector('.period-select')?.textContent?.includes(text), {}, label)
    await settle()
  }
  async function settle() {
    await page.waitForFunction(() => document.querySelector('.bs-page')?.getAttribute('aria-busy') === 'false', { timeout: 5000 })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  }

  scenario = { kind: 'success', payload: { rows: [], balanceCheck: null } }
  await selectPeriod('2026-01')
  await page.waitForFunction(() => document.querySelector('.bs-page')?.textContent?.includes('该期间暂无业务数据'), { timeout: 5000 })
  const empty = await page.$eval('.bs-page', (element) => ({
    text: element.textContent || '',
    entry: !!element.querySelector('.report-entry'),
    retry: !!element.querySelector('.report-retry'),
  }))
  check('已选期间空数据显示业务空态', empty.text.includes('该期间暂无业务数据') && !empty.text.includes('请选择会计期间后查询'), empty.text.slice(-400))
  check('业务空态提供录入和重新查询', empty.entry && empty.retry)
  if (empty.entry) {
    await page.click('.report-entry')
    await page.waitForFunction(() => location.pathname === '/vouchers/new')
    check('空数据录入动作只路由到新建凭证', true)
    await page.goBack({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.report-retry', { visible: true })
  } else {
    check('空数据录入动作只路由到新建凭证', false, '缺少录入按钮')
  }
  if (empty.retry) {
    scenario = { kind: 'success', payload: rowsFor(2, '返回') }
    await page.click('.report-retry')
    await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金返回'))
    check('空数据重新查询恢复报表', true)
    scenario = { kind: 'success', payload: rowsFor(1, '一月') }
    await selectPeriod('2026-01')
    await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金一月'))
  } else {
    check('空数据重新查询恢复报表', false, '缺少重新查询按钮')
    scenario = { kind: 'success', payload: rowsFor(1, '一月') }
  }

  scenario = { kind: 'failure' }
  await selectPeriod('2026-02')
  await page.waitForFunction(() => document.querySelector('.bs-page')?.textContent?.includes('资产负债表加载失败'), { timeout: 5000 })
  const failureWithoutData = await page.$eval('.bs-page', (element) => ({
    text: element.textContent || '',
    oldRow: element.textContent?.includes('货币资金一月'),
    retry: !!element.querySelector('.report-retry'),
  }))
  check('新期间失败不展示上一期间数据', failureWithoutData.text.includes('资产负债表加载失败') && !failureWithoutData.oldRow, failureWithoutData.text.slice(-400))
  if (failureWithoutData.retry) {
    scenario = { kind: 'success', payload: rowsFor(2, '二月') }
    await page.click('.report-retry')
    await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金二月'))
    check('无数据失败重试后恢复当前期间', true)
  } else {
    check('无数据失败重试后恢复当前期间', false, '缺少失败重试按钮')
    scenario = { kind: 'success', payload: rowsFor(2, '二月') }
  }

  if (await page.$('.report-refresh')) {
    scenario = { kind: 'failure' }
    await page.click('.report-refresh')
    await page.waitForFunction(() => document.querySelector('.bs-page')?.textContent?.includes('已保留上次成功数据'), { timeout: 5000 })
    const retained = await page.$eval('.bs-page', (element) => ({
      text: element.textContent || '',
      row: element.textContent?.includes('货币资金二月'),
      retry: !!element.querySelector('.report-retry'),
    }))
    check('同期间刷新失败保留上次成功数据', retained.text.includes('已保留上次成功数据') && retained.row && retained.retry, retained.text.slice(-400))
    scenario = { kind: 'success', payload: rowsFor(2, '恢复') }
    await page.click('.report-retry')
    await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金恢复'))
    check('保留数据后重试更新并清除错误', await page.$eval('.bs-page', (element) => !element.textContent?.includes('已保留上次成功数据')))
  } else {
    check('同期间刷新失败保留上次成功数据', false, '缺少报表刷新入口')
    check('保留数据后重试更新并清除错误', false, '缺少报表刷新入口')
  }

  scenario = { kind: 'permission' }
  await selectPeriod('2026-01')
  await page.waitForFunction(() => document.querySelector('.bs-page')?.textContent?.includes('暂无查看权限'), { timeout: 5000 })
  check('403 显示独立无权限状态', await page.$eval('.bs-page', (element) => element.textContent?.includes('暂无查看权限') || false))

  const beforeClear = reportRequests.length
  if (await page.$('.period-select .el-select__clear')) {
    await page.click('.period-select .el-select__clear')
    await settle()
    check('未选择期间显示独立提示', await page.$eval('.bs-page', (element) => element.textContent?.includes('请选择会计期间') || false))
    check('清空期间不发送空 periodId 请求', reportRequests.length === beforeClear && reportRequests.every((query) => !query.includes('periodId=null') && !query.includes('periodId=undefined') && !query.includes('periodId=&')), reportRequests.join(' | '))
  } else {
    check('未选择期间显示独立提示', false, '期间选择器不可清空')
    check('清空期间不发送空 periodId 请求', false, '期间选择器不可清空')
  }

  periodFailure = true
  await page.goto(`${WEB}/reports/balance-sheet`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.report-retry', { visible: true })
  const periodError = await page.$eval('.bs-page', (element) => element.textContent || '')
  check('期间列表失败显示可恢复错误', periodError.includes('加载失败') && !periodError.includes('该期间暂无业务数据'), periodError.slice(-300))
  periodFailure = false
  scenario = { kind: 'success', payload: rowsFor(2, '期间恢复') }
  await page.click('.report-retry')
  await page.waitForFunction(() => document.querySelector('.bs-table')?.textContent?.includes('货币资金期间恢复'), { timeout: 4000 }).catch(() => {})
  check('期间列表失败后重试重新加载期间和报表', await page.$eval('.bs-table', (element) => element.textContent?.includes('货币资金期间恢复') || false))
  check('资产负债表无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n资产负债表状态回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(`❌ 失败项：${failures.join(' | ')}`); process.exit(1) }
console.log('✅ 资产负债表独立状态与失败恢复通过')
process.exit(0)
