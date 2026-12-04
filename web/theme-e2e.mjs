// Quiet Finance 共享基线：品牌、表单标签、主题事件、暗色变量与减少动态效果
import puppeteer from 'puppeteer-core'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
const BRAND = '通账 Tongzhang Books'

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

const loginResponse = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
})
const login = await loginResponse.json()
if (login.code !== 0 || !login.data?.accessToken) {
  throw new Error(`演示账套登录失败：${JSON.stringify(login)}`)
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 375, height: 812 },
})

try {
  const page = await browser.newPage()
  const runtimeErrors = []
  page.on('pageerror', (error) => runtimeErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') runtimeErrors.push(message.text())
  })
  await page.emulateMediaFeatures([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: 'reduce' },
  ])

  await page.goto(`${WEB}/login`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.login-page .mobile-brand', { visible: true })
  const mobileLogin = await page.evaluate(() => {
    const text = document.body.textContent || ''
    const usernameLabel = document.querySelector('label[for="login-username"]')
    const passwordLabel = document.querySelector('label[for="login-password"]')
    return {
      brand: document.querySelector('.mobile-brand .mobile-title')?.textContent?.trim() || '',
      usernameLabel: usernameLabel?.textContent?.trim() || '',
      passwordLabel: passwordLabel?.textContent?.trim() || '',
      usernameInput: document.querySelector('#login-username')?.getAttribute('aria-label') || '',
      passwordInput: document.querySelector('#login-password')?.getAttribute('aria-label') || '',
      forbiddenBrand: text.includes('智云 · 财务'),
      unsupportedMetric: text.includes('99.9%'),
      emptyProtocolLinks: document.querySelectorAll('a[href^="javascript:"]').length,
      backgroundAnimation: getComputedStyle(document.querySelector('.blob-1')).animationName,
    }
  })
  check('移动登录品牌统一', mobileLogin.brand === BRAND, mobileLogin.brand)
  check('用户名具有持久标签', mobileLogin.usernameLabel === '用户名' && mobileLogin.usernameInput === '用户名', JSON.stringify(mobileLogin))
  check('密码具有持久标签', mobileLogin.passwordLabel === '密码' && mobileLogin.passwordInput === '密码', JSON.stringify(mobileLogin))
  check('移除旧品牌和无依据指标', !mobileLogin.forbiddenBrand && !mobileLogin.unsupportedMetric)
  check('移除空协议链接', mobileLogin.emptyProtocolLinks === 0, String(mobileLogin.emptyProtocolLinks))
  check('减少动态效果关闭背景动画', mobileLogin.backgroundAnimation === 'none', mobileLogin.backgroundAnimation)

  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
    localStorage.removeItem('fm_theme')
  }, login.data)
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(`${WEB}/dashboard`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.aside .logo-title', { visible: true })
  await page.waitForSelector('.theme-toggle', { visible: true })
  const desktop = await page.evaluate(() => ({
    brand: document.querySelector('.aside .logo-title')?.textContent?.trim() || '',
    homeTag: document.querySelector('.aside .logo-home')?.tagName || '',
    oldBrand: document.body.innerText.includes('智云 · 财务'),
  }))
  check('桌面侧栏品牌统一', desktop.brand === BRAND, desktop.brand)
  check('桌面品牌首页入口可键盘操作', desktop.homeTag === 'BUTTON', desktop.homeTag)
  check('工作台不再出现旧品牌', !desktop.oldBrand)

  await page.evaluate(() => {
    window.__quietThemeEvents = []
    window.addEventListener('fm:theme-changed', (event) => {
      window.__quietThemeEvents.push(event.detail)
    })
  })
  await page.click('.theme-toggle')
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
  const dark = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement)
    return {
      stored: localStorage.getItem('fm_theme'),
      events: window.__quietThemeEvents,
      background: styles.getPropertyValue('--el-bg-color').trim(),
      overlay: styles.getPropertyValue('--el-bg-color-overlay').trim(),
      pageToken: styles.getPropertyValue('--fm-bg-page').trim(),
    }
  })
  check('主题切换持久化并派发图表事件', dark.stored === 'dark' && dark.events.length === 1 && dark.events[0]?.dark === true, JSON.stringify(dark))
  check('Element Plus 官方暗色变量已接入', !!dark.background && dark.background !== '#fff' && !!dark.overlay && dark.overlay !== '#fff', JSON.stringify(dark))
  check('自有暗色 token 保持生效', dark.pageToken === '#0a0e1a', dark.pageToken)

  await page.focus('.tenant-select input')
  await page.keyboard.press('Tab')
  const accessibility = await page.$eval('.theme-toggle', (element) => {
    const styles = getComputedStyle(element)
    return {
      focusVisible: element.matches(':focus-visible'),
      outlineStyle: styles.outlineStyle,
      outlineWidth: styles.outlineWidth,
      transitionDuration: styles.transitionDuration,
    }
  })
  check('键盘焦点具有清晰焦点环', accessibility.focusVisible && accessibility.outlineStyle !== 'none' && parseFloat(accessibility.outlineWidth) >= 2, JSON.stringify(accessibility))
  check('减少动态效果关闭控件过渡', accessibility.transitionDuration.split(',').every((value) => parseFloat(value) === 0), accessibility.transitionDuration)

  await page.setViewport({ width: 375, height: 812 })
  await page.waitForSelector('.hamburger', { visible: true })
  await page.click('.hamburger')
  await page.waitForSelector('.fm-drawer .drawer-inner .logo-title', { visible: true })
  const drawerBrand = await page.$eval('.fm-drawer .drawer-inner .logo-title', (element) => element.textContent?.trim() || '')
  check('移动抽屉品牌统一', drawerBrand === BRAND, drawerBrand)
  check('共享 UI 无运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}

console.log(`\n共享 UI 回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) {
  console.error(`❌ 失败项：${failures.join(' | ')}`)
  process.exit(1)
}
console.log('✅ Quiet Finance 共享基线通过')
