import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = 'http://127.0.0.1:5199'
const API = 'http://127.0.0.1:3100/api/v1'
const OUT = process.env.OUT_DIR || '/tmp/tz-shots'
mkdirSync(OUT, { recursive: true })
const login = await (await fetch(`${API}/auth/login`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({username:'admin',password:'Admin@123'}) })).json()
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args:['--no-sandbox','--disable-gpu'], defaultViewport:{width:1440,height:900} })
const page = await browser.newPage()
async function shot(name) { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false }); console.log('SAVED', name) }
for (const theme of ['light','dark']) {
  await page.goto(`${WEB}/login`, { waitUntil:'domcontentloaded' })
  await page.evaluate((t) => { localStorage.clear(); localStorage.setItem('fm_theme', t) }, theme)
  await page.reload({ waitUntil:'domcontentloaded' })
  await page.waitForSelector('.login-page', { visible: true })
  await new Promise(r => setTimeout(r, 500))
  await shot(`login-${theme}`)
}
await page.evaluate((p) => {
  localStorage.setItem('fm_token', p.accessToken)
  localStorage.setItem('fm_refresh', p.refreshToken || '')
  localStorage.setItem('fm_user', JSON.stringify(p.user))
  localStorage.setItem('fm_tenants', JSON.stringify(p.tenants))
  localStorage.setItem('fm_tenant_id', String(p.currentTenantId))
  localStorage.setItem('fm_theme', 'light')
}, login.data)
await page.goto(`${WEB}/reports/balance-sheet`, { waitUntil:'networkidle2' })
await page.waitForFunction(() => document.querySelector('.bs-page')?.getAttribute('aria-busy') === 'false', { timeout: 20000 })
await new Promise(r => setTimeout(r, 800))
await shot('balance-sheet-light')
await page.goto(`${WEB}/dashboard`, { waitUntil:'networkidle2' })
await new Promise(r => setTimeout(r, 1200))
await shot('dashboard-light')
await page.setViewport({ width: 375, height: 812 })
await page.goto(`${WEB}/vouchers`, { waitUntil:'networkidle2' })
await new Promise(r => setTimeout(r, 1200))
await shot('vouchers-375')
await browser.close()
process.exit(0)
