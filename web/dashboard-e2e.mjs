// 经营看板：真实适配器 + 请求拦截 + ECharts option 的端到端回归
import puppeteer from 'puppeteer-core'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'

const fixture = {
  asOf: '2026-02',
  cashPosition: 262600,
  receivable: { outstanding: 345500, overdue: 1200 },
  payable: { outstanding: 259900 },
  currentPeriod: { revenue: 150000, cost: 0, expenses: 10400, netProfit: 139600 },
  trend: [
    { month: '2026-01', revenue: 80000, expense: 50000, profit: 30000 },
    { month: '2026-02', revenue: 150000, expense: 10400, profit: 139600 },
  ],
  topExpenses: [{ name: '差旅费', amount: 6800 }, { name: '办公费', amount: 3600 }],
  todos: { pendingVouchers: 3, pendingClaims: 2 },
  balanceCheck: null,
  _cached: false,
}
const emptyFixture = {
  ...fixture,
  cashPosition: 0,
  receivable: { outstanding: 0, overdue: 0 },
  payable: { outstanding: 0 },
  currentPeriod: { revenue: 0, cost: 0, expenses: 0, netProfit: 0 },
  trend: [],
  topExpenses: [],
  todos: { pendingVouchers: 0, pendingClaims: 0 },
}

function luminance(rgb) {
  const parts = (rgb.match(/[\d.]+/g) || []).map(Number)
  const alpha = parts.length > 3 ? parts[3] : 1
  const channels = parts.slice(0, 3).map((value) => (value * alpha + 255 * (1 - alpha)) / 255)
  const linear = channels.map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
}
function contrastRatio(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

let passed = 0
const failures = []
function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ✅ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const login = await (await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
})).json()
if (!login.data?.accessToken) throw new Error(`登录失败：${JSON.stringify(login)}`)

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1440, height: 900 },
})

try {
  const page = await browser.newPage()
  const runtimeErrors = []
  page.on('pageerror', (error) => runtimeErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('模拟看板失败') && !message.text().includes('status of 500')) runtimeErrors.push(message.text())
  })
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
  await page.setRequestInterception(true)
  let scenario = { kind: 'success', payload: fixture, delay: 250 }
  page.on('request', async (request) => {
    if (!request.url().includes('/api/v1/dashboard/summary')) {
      await request.continue()
      return
    }
    if (scenario.delay) await new Promise((resolve) => setTimeout(resolve, scenario.delay))
    if (scenario.kind === 'failure') {
      await request.respond({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 500, message: '模拟看板失败' }),
      })
      return
    }
    await request.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, message: 'ok', data: scenario.payload }),
    })
  })

  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
    localStorage.removeItem('fm_theme')
    localStorage.removeItem('fm_dashboard_help')
  }, login.data)

  await page.goto(`${WEB}/dashboard`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.dashboard')
  const loading = await page.$eval('.dashboard', (element) => element.getAttribute('aria-busy'))
  check('加载期间暴露 aria-busy 状态', loading === 'true', String(loading))
  await page.waitForFunction(() => document.querySelector('.dashboard')?.textContent?.includes('262,600.00'))

  const success = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.dashboard-kpis > .stat-card')]
    const text = document.querySelector('.dashboard')?.textContent || ''
    return {
      count: cards.length,
      tops: [...new Set(cards.map((card) => Math.round(card.getBoundingClientRect().top)))],
      labels: cards.map((card) => card.querySelector('.stat-label')?.textContent?.trim() || ''),
      ar: text.includes('345,500.00'),
      ap: text.includes('259,900.00'),
      profit: text.includes('139,600.00'),
      unsupportedCopy: text.includes('盈利状态良好'),
      workspace: !!document.querySelector('.dashboard-workspace'),
      trend: !!document.querySelector('.trend-panel'),
      todos: !!document.querySelector('.todo-panel'),
      secondary: !!document.querySelector('.secondary-expenses'),
    }
  })
  check('桌面仅四个 KPI 且同一行', success.count === 4 && success.tops.length === 1, JSON.stringify(success))
  check('KPI 统一为资金、应收、应付和净利润', ['资金头寸', '应收账款', '应付账款', '本期净利润(2026-02)'].every((label, index) => success.labels[index] === label), success.labels.join(' | '))
  check('真实适配器保留应收应付和净利润', success.ar && success.ap && success.profit, JSON.stringify(success))
  check('移除无依据经营评价', !success.unsupportedCopy)
  check('趋势与待办构成主工作区', success.workspace && success.trend && success.todos, JSON.stringify(success))
  check('费用 TOP5 位于次级区域', success.secondary)
  const badgeColors = await page.$eval('.todo-line.has-todo .todo-badge', (element) => {
    const styles = getComputedStyle(element)
    return { foreground: styles.color, background: styles.backgroundColor }
  })
  const badgeContrast = contrastRatio(badgeColors.foreground, badgeColors.background)
  check('待办数字在亮色主题下清晰可读', badgeContrast >= 4.5, `contrast=${badgeContrast.toFixed(2)} colors=${JSON.stringify(badgeColors)}`)

  const initialHelp = await page.$('details.quick-start-card')
  check('使用指引默认收起且可展开', !!initialHelp && !(await initialHelp.evaluate((element) => element.open)))
  if (initialHelp) {
    await initialHelp.$eval('summary', (element) => element.click())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('details.quick-start-card')
    check('使用指引展开状态刷新后保留', await page.$eval('details.quick-start-card', (element) => element.open))
    await page.$eval('details.quick-start-card summary', (element) => element.click())
  } else {
    check('使用指引展开状态刷新后保留', false, '缺少可持久化 details 指引')
  }

  await page.waitForFunction(() => document.querySelector('.dashboard')?.textContent?.includes('262,600.00'))
  await page.setViewport({ width: 375, height: 812 })
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, { timeout: 2500 }).catch(() => {})
  const mobileLayout = await page.evaluate(() => {
    const rect = document.querySelector('.dashboard-refresh')?.getBoundingClientRect()
    const offenders = [...document.querySelectorAll('body *')].map((element) => {
      const box = element.getBoundingClientRect()
      return { tag: element.tagName, className: String(element.className).slice(0, 100), left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width) }
    }).filter((item) => item.right > innerWidth + 1 || item.left < -1).slice(0, 8)
    return { width: rect?.width || 0, height: rect?.height || 0, viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth, offenders }
  })
  check('移动端刷新按钮保持圆形且无横向溢出', Math.abs(mobileLayout.width - 32) <= 1 && Math.abs(mobileLayout.height - 32) <= 1 && mobileLayout.scrollWidth <= mobileLayout.viewport, JSON.stringify(mobileLayout))
  await page.setViewport({ width: 1440, height: 900 })
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  const lightOption = await page.evaluate(async () => {
    const echarts = await import('/src/utils/echarts.ts')
    const element = document.querySelector('.trend-chart') || document.querySelector('.chart-row .chart')
    if (!element) return null
    const chart = echarts.getInstanceByDom(element)
    return chart?.getOption() || null
  })
  check('趋势图真实实例已渲染', !!lightOption?.series?.[0]?.data?.length, JSON.stringify(lightOption?.series?.[0]?.data || null))
  await page.click('.theme-toggle')
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
  const darkOption = await page.evaluate(async () => {
    const echarts = await import('/src/utils/echarts.ts')
    const element = document.querySelector('.trend-chart') || document.querySelector('.chart-row .chart')
    if (!element) return null
    const chart = echarts.getInstanceByDom(element)
    const option = chart?.getOption()
    return option ? {
      axis: option.xAxis?.[0]?.axisLabel?.color,
      legend: option.legend?.[0]?.textStyle?.color,
      tooltip: option.tooltip?.[0]?.backgroundColor,
    } : null
  })
  check('暗色切换重绘坐标轴图例和提示框', darkOption?.axis === '#94a3b8' && darkOption?.legend === '#94a3b8' && darkOption?.tooltip === '#1c2440', JSON.stringify(darkOption))

  scenario = { kind: 'failure', delay: 0 }
  const failedResponse = page.waitForResponse((response) => response.url().includes('/api/v1/dashboard/summary'))
  await page.$eval('.page-header-actions button', (element) => element.click())
  await failedResponse
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  const partialFailure = await page.evaluate(() => ({
    error: document.querySelector('.dashboard-error')?.textContent || '',
    oldCash: document.querySelector('.dashboard')?.textContent?.includes('262,600.00'),
    empty: document.querySelector('.dashboard')?.textContent?.includes('暂无趋势数据'),
    retry: !!document.querySelector('.dashboard-retry'),
  }))
  check('局部刷新失败显示独立错误且保留旧数据', partialFailure.error.includes('看板刷新失败') && partialFailure.oldCash && !partialFailure.empty, JSON.stringify(partialFailure))
  check('局部失败提供重试按钮', partialFailure.retry)
  if (partialFailure.retry) {
    scenario = { kind: 'success', payload: { ...fixture, cashPosition: 300000 }, delay: 0 }
    await page.click('.dashboard-retry')
    await page.waitForFunction(() => document.querySelector('.dashboard')?.textContent?.includes('300,000.00'))
    check('重试恢复并更新看板数据', await page.$eval('.dashboard', (element) => !element.textContent?.includes('看板刷新失败') && element.textContent?.includes('300,000.00')))
  } else {
    check('重试恢复并更新看板数据', false, '没有可点击的重试按钮')
  }

  scenario = { kind: 'success', payload: emptyFixture, delay: 0 }
  const emptyResponse = page.waitForResponse((response) => response.url().includes('/api/v1/dashboard/summary'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await emptyResponse
  await page.waitForSelector('.dashboard')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  const empty = await page.evaluate(() => ({
    error: !!document.querySelector('.dashboard-error'),
    trend: document.querySelector('.dashboard')?.textContent?.includes('暂无趋势数据'),
    expense: document.querySelector('.dashboard')?.textContent?.includes('暂无费用数据'),
    zero: document.querySelector('.dashboard')?.textContent?.includes('0.00'),
  }))
  check('业务空态与请求错误明确区分', !empty.error && empty.trend && empty.expense && empty.zero, JSON.stringify(empty))

  scenario = { kind: 'failure', delay: 0 }
  const initialFailureResponse = page.waitForResponse((response) => response.url().includes('/api/v1/dashboard/summary'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await initialFailureResponse
  await page.waitForSelector('.dashboard')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  const initialFailure = await page.evaluate(() => ({
    error: document.querySelector('.dashboard-error')?.textContent || '',
    empty: document.querySelector('.dashboard')?.textContent?.includes('暂无趋势数据'),
    retry: !!document.querySelector('.dashboard-retry'),
  }))
  check('首次加载失败不误报业务空态', initialFailure.error.includes('看板数据加载失败') && !initialFailure.empty && initialFailure.retry, JSON.stringify(initialFailure))
  check('看板无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}

console.log(`\n经营看板回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) {
  console.error(`❌ 失败项：${failures.join(' | ')}`)
  process.exit(1)
}
console.log('✅ 经营看板状态、布局与主题回归通过')
