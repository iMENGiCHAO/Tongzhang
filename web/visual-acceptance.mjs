// 阶段0–1真实隔离账套视觉验收：375/768/1440 × light/dark 截图与几何检查
import puppeteer from 'puppeteer-core'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
const OUT = new URL('../docs/screenshots/', import.meta.url).pathname
const widths = [375, 768, 1440]
const themes = ['light', 'dark']
const results = []
let failed = 0

const login = await (await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
})).json()
if (!login.data?.accessToken) throw new Error(`隔离账套登录失败：${JSON.stringify(login)}`)
const vouchers = await (await fetch(`${API}/vouchers?page=1&pageSize=50`, {
  headers: { Authorization: `Bearer ${login.data.accessToken}` },
})).json()
const voucher = vouchers.data?.list?.find((row) => row.status === 0) || vouchers.data?.list?.[0]
if (!voucher?.id) throw new Error('隔离账套没有可用于编辑页截图的凭证')

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1440, height: 1000 },
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.stack || error.message || String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => localStorage.clear())

  async function settle() {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  }
  async function capture(name, width, theme) {
    await page.setViewport({ width, height: width === 375 ? 812 : 1000 })
    await page.evaluate((value) => {
      localStorage.setItem('fm_theme', value)
      document.documentElement.classList.toggle('dark', value === 'dark')
    }, theme)
    await settle()
    const metrics = await page.evaluate(() => ({
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      title: document.querySelector('h1, .page-header-title, .mobile-title')?.textContent?.trim() || '',
    }))
    const file = `${name}-${width}-${theme}.png`
    await page.screenshot({ path: OUT + file, fullPage: true })
    const ok = metrics.scrollWidth <= metrics.viewport
    if (!ok) failed++
    results.push({ file, ok, ...metrics })
    console.log(`  ${ok ? '✅' : '❌'} ${file} width=${metrics.scrollWidth}/${metrics.viewport}`)
  }

  for (const theme of themes) {
    for (const width of widths) {
      await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.login-page', { visible: true })
      await capture('login', width, theme)
    }
  }

  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
    localStorage.setItem('fm_dashboard_help', '0')
  }, login.data)

  const pages = [
    {
      name: 'dashboard', path: '/dashboard',
      ready: () => page.waitForSelector('.dashboard-kpis .stat-card, .trend-chart canvas', { visible: true }),
    },
    {
      name: 'vouchers', path: '/vouchers',
      ready: () => page.waitForSelector('.voucher-table .el-table__row', { visible: true }),
    },
    {
      name: 'voucher-edit', path: `/vouchers/${voucher.id}/edit`,
      ready: async () => {
        await page.waitForSelector('.entry-workspace', { visible: true })
        await page.waitForFunction(() => /记-\d+/.test(document.querySelector('.page-header-title')?.textContent || ''), { timeout: 20000 })
      },
    },
    {
      name: 'balance-sheet', path: '/reports/balance-sheet',
      ready: () => page.waitForFunction(() => document.querySelector('.bs-page')?.getAttribute('aria-busy') === 'false' && !!document.querySelector('.bs-table .el-table__row'), { timeout: 20000 }),
    },
  ]

  for (const item of pages) {
    for (const theme of themes) {
      for (const width of widths) {
        await page.evaluate((value) => localStorage.setItem('fm_theme', value), theme)
        await page.goto(WEB + item.path, { waitUntil: 'domcontentloaded' })
        await item.ready()
        await capture(item.name, width, theme)
      }
    }
  }

  await page.setViewport({ width: 1440, height: 1000 })
  await page.goto(`${WEB}/dashboard`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.dashboard-kpis', { visible: true })
  const focusPath = []
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    focusPath.push(await page.evaluate(() => ({
      tag: document.activeElement?.tagName || '',
      label: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim().slice(0, 60) || '',
      focusVisible: document.activeElement?.matches(':focus-visible') || false,
    })))
  }
  const keyboardOk = focusPath.some((item) => item.focusVisible && item.label)
  if (!keyboardOk) failed++
  console.log(`  ${keyboardOk ? '✅' : '❌'} 键盘焦点路径 ${JSON.stringify(focusPath)}`)
  if (errors.length) {
    failed++
    console.error('浏览器控制台错误:', errors.slice(0, 10))
  }
  console.log(`视觉验收：${results.length} 张截图；页面级溢出 ${results.filter((item) => !item.ok).length}；控制台错误 ${errors.length}`)
} finally {
  await browser.close()
}
if (failed) process.exit(1)
console.log('✅ 真实隔离账套视觉验收通过')
