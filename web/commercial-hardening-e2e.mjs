// 商用加固回归:登录页主题、报表清空状态、弱化文字对比度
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
if (!login.data?.accessToken) throw new Error(`登录失败:${JSON.stringify(login)}`)

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1440, height: 900 },
})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))

  // 1) 登录页必须沿用已保存的暗色偏好
  await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => localStorage.setItem('fm_theme', 'dark'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.login-page', { visible: true })
  const loginDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))
  check('登录页沿用已保存暗色主题', loginDark === true, String(loginDark))

  // 2) 弱化文字在亮/暗两种主题下都满足 AA 4.5:1
  const contrast = await page.evaluate(() => {
    function parse(color) {
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
    }
    function lum(rgb) {
      const c = rgb.map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      })
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }
    function ratio(a, b) {
      const la = lum(a), lb = lum(b)
      const hi = Math.max(la, lb), lo = Math.min(la, lb)
      return (hi + 0.05) / (lo + 0.05)
    }
    const probe = document.createElement('span')
    probe.className = 'text-muted'
    probe.textContent = 'x'
    document.body.appendChild(probe)
    const fg = parse(getComputedStyle(probe).color)
    probe.remove()
    const bodyBg = parse(getComputedStyle(document.body).backgroundColor)
    return { fg, bodyBg, ratio: fg && bodyBg ? ratio(fg, bodyBg) : 0 }
  })
  check('暗色弱化文字对比度 ≥ 4.5', contrast.ratio >= 4.5, JSON.stringify(contrast))

  await page.evaluate(() => localStorage.setItem('fm_theme', 'light'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.login-page', { visible: true })
  const lightContrast = await page.evaluate(() => {
    function parse(color) {
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
    }
    function lum(rgb) {
      const c = rgb.map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      })
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }
    function ratio(a, b) {
      const la = lum(a), lb = lum(b)
      const hi = Math.max(la, lb), lo = Math.min(la, lb)
      return (hi + 0.05) / (lo + 0.05)
    }
    const probe = document.createElement('span')
    probe.className = 'text-muted'
    probe.textContent = 'x'
    document.body.appendChild(probe)
    const fg = parse(getComputedStyle(probe).color)
    probe.remove()
    const bg = parse(getComputedStyle(document.body).backgroundColor)
    return { fg, bg, ratio: fg && bg ? ratio(fg, bg) : 0 }
  })
  check('亮色弱化文字对比度 ≥ 4.5', lightContrast.ratio >= 4.5, JSON.stringify(lightContrast))

  // 3) 报表清空期间后必须回到「请选择」,不能残留错误态
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
  }, login.data)
  await page.goto(`${WEB}/reports/balance-sheet`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.bs-page')?.getAttribute('aria-busy') === 'false', { timeout: 20000 })
  // el-select 的清除按钮默认透明,必须先 hover 再查询可见性
  await page.hover('.period-select')
  await new Promise((resolve) => setTimeout(resolve, 300))
  const clearBtn = await page.$('.period-select .el-select__clear')
  check('期间选择器可清空', !!clearBtn)
  if (clearBtn) {
    await page.click('.period-select .el-select__clear')
    await page.waitForFunction(() => document.querySelector('.bs-page')?.getAttribute('aria-busy') === 'false', { timeout: 10000 })
    const text = await page.$eval('.bs-page', (el) => el.textContent || '')
    check('清空期间后显示请选择会计期间', text.includes('请选择会计期间'), text.slice(0, 160))
    check('清空期间后不残留加载失败文案', !text.includes('加载失败'), text.slice(0, 160))
  }
  check('页面无运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n商用加固回归结果:${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(`❌ 失败项:${failures.join(' | ')}`); process.exit(1) }
console.log('✅ 商用加固回归通过')
process.exit(0)
