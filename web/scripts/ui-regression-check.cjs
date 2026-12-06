#!/usr/bin/env node
/**
 * UI 回归自检(A19 移动端横向溢出 + A11 打印样式)
 *
 * 用法:
 *   1) 终端 A: cd web && pnpm exec vite --config vite.mock.config.ts   # mock API 开发服务器(127.0.0.1:5199)
 *   2) 终端 B: cd web && pnpm ui:regression
 *
 * 断言:
 *   A19 375px 视口下,各业务页(含弹窗打开时)document.documentElement.scrollWidth <= innerWidth(整页不横向溢出)
 *   A11 打印媒体下,.pager/.el-pagination 不显示;表格容器不再横向裁切;固定列不再 sticky
 *
 * 退出码:0 = 全部通过;1 = 有断言失败。
 */
const puppeteer = require('puppeteer-core')

const BASE = process.env.FM_UI_BASE || 'http://127.0.0.1:5199'
const CHROME = process.env.FM_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const MOBILE_WIDTH = 375

const failures = []

function check(name, ok, detail) {
  const line = (ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  ' + detail : '')
  console.log(line)
  if (!ok) failures.push(name)
}

async function waitFor(page, fn, timeout = 45000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try {
      const ok = await page.evaluate(fn)
      if (ok) return true
    } catch (e) { /* 导航中,忽略 */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

async function login(page) {
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 90000 })
  await new Promise((r) => setTimeout(r, 2500))
  const res = await page.evaluate(async () => {
    const r = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'demo1234' }),
    })
    return await r.json()
  })
  const d = res && res.data
  if (!d || !d.token) throw new Error('mock 登录失败:请确认 mock dev server 已启动')
  await page.evaluate((u) => {
    localStorage.setItem('fm_token', u.token)
    localStorage.setItem('fm_refresh', u.refreshToken)
    localStorage.setItem('fm_user', JSON.stringify({ id: u.user.id, username: u.user.username, realName: u.user.realName, isSuper: true, perms: ['*'] }))
    localStorage.setItem('fm_tenants', JSON.stringify(u.tenants))
    localStorage.setItem('fm_tenant_id', String(u.currentTenant.id))
  }, d)
}

async function overflow(page) {
  return await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
}

async function checkMobile(page, routes) {
  await page.setViewport({ width: MOBILE_WIDTH, height: 800 })
  for (const route of routes) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await new Promise((r) => setTimeout(r, 2500))
    await waitFor(page, () => !!document.querySelector('.el-table') || !!document.querySelector('.el-card'))
    const m = await overflow(page)
    check('A19 ' + route + ' 页面无横向溢出', m.scrollWidth <= m.innerWidth, 'scrollWidth=' + m.scrollWidth + ' innerWidth=' + m.innerWidth)
  }
}

async function checkArapDialogs(page) {
  await page.goto(BASE + '/arap', { waitUntil: 'domcontentloaded', timeout: 90000 })
  await new Promise((r) => setTimeout(r, 2500))
  await waitFor(page, () => !!document.querySelector('.arap-table'))
  for (const label of ['新增单据', '单据核销']) {
    await page.evaluate((lb) => {
      const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes(lb))
      if (btn) btn.click()
    }, label)
    const opened = await waitFor(page, () => !!document.querySelector('.el-dialog'))
    await new Promise((r) => setTimeout(r, 1200))
    const m = await overflow(page)
    check('A19 /arap 打开「' + label + '」弹窗后无横向溢出', opened && m.scrollWidth <= m.innerWidth, 'scrollWidth=' + m.scrollWidth + ' innerWidth=' + m.innerWidth)
    await page.keyboard.press('Escape')
    await new Promise((r) => setTimeout(r, 800))
  }
}

async function checkPrint(page, routes) {
  await page.setViewport({ width: 1280, height: 900 })
  for (const route of routes) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await new Promise((r) => setTimeout(r, 2500))
    await waitFor(page, () => !!document.querySelector('.el-table'))
    await page.emulateMediaType('print')
    await new Promise((r) => setTimeout(r, 600))
    const m = await page.evaluate(() => {
      const pager = document.querySelector('.pager')
      const pagination = document.querySelector('.el-pagination')
      const bw = document.querySelector('.el-table__body-wrapper')
      const fixed = document.querySelector('.el-table-fixed-column--right')
      const display = (el) => (el ? getComputedStyle(el).display : 'not-found')
      return {
        pager: display(pager),
        pagination: display(pagination),
        bodyOverflowX: bw ? getComputedStyle(bw).overflowX : 'not-found',
        fixedPosition: fixed ? getComputedStyle(fixed).position : 'not-found',
      }
    })
    check('A11 ' + route + ' 打印时隐藏分页控件', m.pager === 'none' && m.pagination === 'none', 'pager=' + m.pager + ' pagination=' + m.pagination)
    check('A11 ' + route + ' 打印时宽表不裁切且固定列不 sticky', m.bodyOverflowX === 'visible' && m.fixedPosition === 'static', 'bodyOverflowX=' + m.bodyOverflowX + ' fixed=' + m.fixedPosition)
    await page.emulateMediaType(null)
  }
}

async function checkVoucherListErrorState(page) {
  await page.setRequestInterception(true)
  const handler = (req) => {
    if (req.url().includes('/api/v1/vouchers') && req.method() === 'GET') req.abort('failed')
    else req.continue()
  }
  page.on('request', handler)
  try {
    await page.goto(BASE + '/vouchers', { waitUntil: 'domcontentloaded', timeout: 90000 })
    await new Promise((r) => setTimeout(r, 2500))
    await waitFor(page, () => !!document.querySelector('.el-table'))
    await new Promise((r) => setTimeout(r, 1500))
    const info = await page.evaluate(() => {
      const title = document.querySelector('.empty-title')
      const retry = [...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('重试'))
      return { title: title ? (title.textContent || '').trim() : '', retry }
    })
    check('A21 凭证列表接口失败时显示错误态与重试入口', info.title.includes('凭证列表加载失败') && info.retry, 'title=' + info.title + ' retry=' + info.retry)
  } finally {
    page.off('request', handler)
    await page.setRequestInterception(false)
  }
}
async function main() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  try {
    const page = await browser.newPage()
    await login(page)
    await checkMobile(page, ['/vouchers', '/expense/mine', '/invoices', '/base/partners', '/system/logs', '/arap'])
    await checkArapDialogs(page)
    await checkPrint(page, ['/vouchers', '/arap'])
    await checkVoucherListErrorState(page)
  } finally {
    await browser.close()
  }
  if (failures.length) {
    console.error('\nUI 回归自检失败 ' + failures.length + ' 项:\n- ' + failures.join('\n- '))
    process.exit(1)
  }
  console.log('\nUI 回归自检全部通过')
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})