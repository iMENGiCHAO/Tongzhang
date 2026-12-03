// 现金流量表打印回归:捕获打印窗口 HTML,验证标题、期间、表头与当前行真实进入正文
import puppeteer from 'puppeteer-core'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'

let passed = 0
let failed = 0
const failures = []
function check(name, cond, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✅ ${name}`)
  } else {
    failed++
    failures.push(name)
    console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const login = await (await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
})).json()
check('登录演示账套', login.code === 0 && !!login.data?.accessToken)
if (!login.data?.accessToken) process.exit(1)

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1440, height: 900 },
})

try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  await page.evaluateOnNewDocument(() => {
    window.__printHtml = ''
    window.print = () => {}
    window.open = () => ({
      document: {
        write: (html) => { window.__printHtml += html },
        close: () => {},
      },
      print: () => {},
      close: () => {},
    })
  })

  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
  }, login.data)

  await page.goto(`${WEB}/reports/cash-flow`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === '打印')
    return !!button && !button.disabled
  }, { timeout: 20000 })

  const pageState = await page.evaluate(() => ({
    period: document.querySelector('.cf-period')?.textContent?.trim() || '',
    firstRow: document.querySelector('.cf-table .el-table__body-wrapper tbody tr td:nth-child(2) .cf-cell > span:last-child')?.textContent?.trim() || '',
  }))
  check('现金流页面加载期间与当前行', !!pageState.period && !!pageState.firstRow, JSON.stringify(pageState))

  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === '打印')
    if (!(button instanceof HTMLButtonElement)) throw new Error('打印按钮不存在')
    button.click()
  })
  await page.waitForFunction(() => window.__printHtml.includes('<!doctype html>'), { timeout: 5000 })
 const html = await page.evaluate(() => window.__printHtml)
  const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] || ''
  const body = html.match(/<body>([\s\S]*?)<\/body>/)?.[1] || ''

  check('打印标题为现金流量表', title === '现金流量表', title.slice(0, 80))
  check('打印正文包含会计期间', !!pageState.period && body.includes(pageState.period), pageState.period)
  check('打印正文包含完整表头', ['行次', '项目', '本期金额', '本年累计'].every((label) => body.includes(label)))
  check('打印正文包含当前现金流项目', !!pageState.firstRow && body.includes(pageState.firstRow), pageState.firstRow)
  check('打印正文不包含 undefined', !body.includes('undefined'), body.slice(0, 80))
  check('页面无运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}

console.log(`\n打印回归结果:${passed} / ${passed + failed}`)
if (failed) {
  console.error('❌ 失败项:' + failures.join(' | '))
  process.exit(1)
}
console.log('✅ 现金流量表打印正文完整')
