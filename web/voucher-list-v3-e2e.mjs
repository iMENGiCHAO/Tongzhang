// 凭证列表 v3：操作分层、原方法触发、密度与当前用户筛选视图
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
const otherUser = Number(login.data.user.id) + 1000
const rows = [
  { id: 901, word: '记', no: 1, date: '2026-02-01', periodId: 2, memo: '草稿凭证', totalDebit: 1234.56, totalCredit: 1234.56, status: 0, sourceType: 0, createdBy: login.data.user.id, creator: { realName: '会计' }, auditor: null },
  { id: 902, word: '记', no: 2, date: '2026-02-02', periodId: 2, memo: '待审核凭证', totalDebit: 2000, totalCredit: 2000, status: 1, sourceType: 0, createdBy: otherUser, creator: { realName: '其他会计' }, auditor: null },
  { id: 903, word: '记', no: 3, date: '2026-02-03', periodId: 2, memo: '已记账凭证', totalDebit: 3000, totalCredit: 3000, status: 2, sourceType: 0, createdBy: otherUser, creator: { realName: '其他会计' }, auditor: { realName: '财务主管' } },
]
const detail = {
  ...rows[2], attachmentCount: 0,
  entries: [
    { id: 1, lineNo: 1, summary: '销售收款', subjectId: 1, subject: { code: '1001', name: '库存现金' }, debit: 3000, credit: 0 },
    { id: 2, lineNo: 2, summary: '销售收入', subjectId: 2, subject: { code: '6001', name: '主营业务收入' }, debit: 0, credit: 3000 },
  ],
}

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
    if (message.type() === 'error') runtimeErrors.push(message.text())
  })
  await page.evaluateOnNewDocument(() => {
    window.__printHtml = ''
    window.print = () => {}
    window.open = () => ({
      document: { write: (html) => { window.__printHtml += html }, close: () => {} },
      print: () => {}, close: () => {},
    })
  })
  await page.setRequestInterception(true)
  page.on('request', async (request) => {
    const path = new URL(request.url()).pathname
    if (path === '/api/v1/vouchers') {
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, message: 'ok', data: { list: rows, total: rows.length, page: 1, pageSize: 20 } }) })
      return
    }
    if (/^\/api\/v1\/vouchers\/\d+$/.test(path)) {
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, message: 'ok', data: detail }) })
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
    for (const key of Object.keys(localStorage)) if (key.startsWith('fm_voucher_view:')) localStorage.removeItem(key)
  }, login.data)
  await page.goto(`${WEB}/vouchers`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.voucher-table')?.textContent?.includes('已记账凭证'))

  const density = await page.evaluate(() => {
    const no = document.querySelector('.voucher-no')
    const date = [...document.querySelectorAll('.voucher-table .el-table__body-wrapper tbody tr td')].find((cell) => cell.textContent?.trim() === '2026-02-01')
    const amount = [...document.querySelectorAll('.voucher-table .el-table__body-wrapper tbody tr td')].find((cell) => cell.textContent?.includes('1,234.56'))
    const filterLabels = [...document.querySelectorAll('.voucher-filter .filter-field > .filter-label')].map((element) => element.textContent?.trim())
    return {
      noWrap: no ? getComputedStyle(no).whiteSpace : 'missing',
      dateWrap: date ? getComputedStyle(date).whiteSpace : 'missing',
      amountAlign: amount ? getComputedStyle(amount).textAlign : 'missing',
      filterLabels,
    }
  })
  check('凭证号与日期不换行', density.noWrap === 'nowrap' && density.dateWrap === 'nowrap', JSON.stringify(density))
  check('金额列右对齐', density.amountAlign === 'right', density.amountAlign)
  check('筛选项具有可访问持久名称', ['会计期间', '状态', '日期范围', '摘要 / 备注', '最低金额', '最高金额'].every((label) => density.filterLabels.includes(label)), density.filterLabels.join(' | '))

  const actions = await page.evaluate(() => [901, 902, 903].map((id) => {
    const row = document.querySelector(`#voucher-row-${id}`)
    return {
      id,
      primary: [...(row?.querySelectorAll(':scope > .action-primary') || [])].map((element) => element.textContent?.trim()),
      more: row?.querySelector('.row-more')?.textContent?.trim() || '',
    }
  }))
  check('草稿保留提交主操作并收纳更多', actions[0]?.primary.length === 1 && actions[0].primary[0] === '提交' && actions[0].more.includes('更多'), JSON.stringify(actions))
  check('待审核保留审核记账主操作', actions[1]?.primary.length === 1 && actions[1].primary[0] === '审核记账' && actions[1].more.includes('更多'), JSON.stringify(actions))
  check('已记账保留打印主操作', actions[2]?.primary.length === 1 && actions[2].primary[0] === '打印' && actions[2].more.includes('更多'), JSON.stringify(actions))

  const keywordSelector = '.voucher-filter input[placeholder="摘要 / 备注"]'
  await page.type(keywordSelector, '银行')
  if (await page.$('.save-view')) {
    await page.click('.save-view')
    const saved = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('fm_voucher_view:')).map(([key, value]) => ({ key, value })))
    check('筛选视图保存到当前用户', saved.length === 1 && saved[0].value.includes('银行'), JSON.stringify(saved))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector(keywordSelector)
    check('刷新后恢复已保存筛选', await page.$eval(keywordSelector, (element) => element.value === '银行'))
    await page.evaluate(() => [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '重置')?.click())
    await page.waitForFunction((selector) => document.querySelector(selector)?.value === '', {}, keywordSelector)
    const cleared = await page.evaluate(() => !Object.keys(localStorage).some((key) => key.startsWith('fm_voucher_view:')))
    check('重置清除筛选与已保存视图', cleared)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector(keywordSelector)
    check('重置后刷新不再恢复旧筛选', await page.$eval(keywordSelector, (element) => element.value === ''))
  } else {
    check('筛选视图保存到当前用户', false, '缺少保存视图按钮')
    check('刷新后恢复已保存筛选', false, '缺少保存视图按钮')
    check('重置清除筛选与已保存视图', false, '缺少保存视图按钮')
    check('重置后刷新不再恢复旧筛选', false, '缺少保存视图按钮')
  }

  async function openMore(id) {
    await page.click(`#voucher-row-${id} .row-more`)
    await page.waitForFunction(() => [...document.querySelectorAll('.el-dropdown-menu')].some((menu) => menu.offsetParent !== null))
  }
  async function visibleMenuText() {
    return page.evaluate(() => [...document.querySelectorAll('.el-dropdown-menu')].filter((menu) => menu.offsetParent !== null).map((menu) => menu.textContent || '').join(' | '))
  }
  async function clickMenu(text) {
    await page.evaluate((label) => {
      const item = [...document.querySelectorAll('.el-dropdown-menu__item')].find((element) => element.offsetParent !== null && element.textContent?.trim() === label)
      if (!item) throw new Error(`菜单项不存在：${label}`)
      item.click()
    }, text)
  }
  async function closeConfirm() {
    await page.waitForSelector('.el-message-box', { visible: true })
    const text = await page.$eval('.el-message-box', (element) => element.textContent || '')
    await page.$eval('.el-message-box__btns button', (element) => element.click())
    await page.waitForFunction(() => !document.querySelector('.el-message-box'))
    return text
  }

  async function backToVoucherList(id) {
    const response = page.waitForResponse((item) => new URL(item.url()).pathname === '/api/v1/vouchers' && item.request().method() === 'GET')
    await page.goBack({ waitUntil: 'domcontentloaded' })
    await response
    await page.waitForFunction((rowId) => location.pathname === '/vouchers' && !!document.querySelector(`#voucher-row-${rowId} .action-primary`), {}, id)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  }

  if (await page.$('.row-more')) {
    await openMore(901)
    const draftMenu = await visibleMenuText()
    check('草稿更多菜单含编辑删除作废', ['编辑', '删除', '作废'].every((text) => draftMenu.includes(text)), draftMenu)
    await clickMenu('删除')
    check('删除仍调用原确认流程', (await closeConfirm()).includes('确认删除草稿凭证'))

    await openMore(901)
    await clickMenu('作废')
    check('作废仍调用原确认流程', (await closeConfirm()).includes('确认作废凭证'))

    await page.click('#voucher-row-901 .action-primary')
    check('提交仍调用原确认流程', (await closeConfirm()).includes('进入审核流程'))

    await openMore(901)
    await clickMenu('编辑')
    await page.waitForFunction(() => location.pathname === '/vouchers/901/edit', { timeout: 5000 }).catch(() => {})
    const editPath = await page.evaluate(() => location.pathname)
    check('编辑入口保持原路由', editPath === '/vouchers/901/edit', `path=${editPath} errors=${runtimeErrors.join(' | ')}`)
    await backToVoucherList(901)

    await page.click('#voucher-row-902 .action-primary')
    check('审核记账仍调用原确认流程', (await closeConfirm()).includes('确认审核记账凭证'))
    await openMore(902)
    await clickMenu('驳回')
    check('驳回仍要求填写原因', (await closeConfirm()).includes('请输入驳回原因'))

    await openMore(903)
    const postedMenu = await visibleMenuText()
    const dangerIsRed = await page.evaluate(() => [...document.querySelectorAll('.el-dropdown-menu__item.danger-menu-item')].some((item) => item.offsetParent !== null && item.textContent?.trim() === '红冲'))
    check('已记账更多菜单保留反审核复制', postedMenu.includes('反审核') && postedMenu.includes('复制'), postedMenu)
    check('红冲位于独立危险分组', dangerIsRed)
    await clickMenu('反审核')
    check('反审核仍调用原确认流程', (await closeConfirm()).includes('反审核后凭证将退回草稿状态'))

    await openMore(903)
    await clickMenu('红冲')
    await page.waitForSelector('.el-dialog', { visible: true })
    check('红冲仍打开原日期确认对话框', await page.$eval('.el-dialog', (element) => element.textContent?.includes('将生成一张与原凭证借贷方向相反的红字凭证') || false))
    await page.$eval('.el-dialog__headerbtn', (element) => element.click())
    await page.waitForFunction(() => !document.querySelector('.el-dialog'))

    await openMore(903)
    await clickMenu('复制')
    await page.waitForFunction(() => location.pathname === '/vouchers/new')
    const copied = await page.evaluate(() => sessionStorage.getItem('fm_voucher_copy') || '')
    check('复制仍写入原分录暂存并进入新建页', copied.includes('已记账凭证') && copied.includes('3000'))
    await backToVoucherList(903)
    await page.click('#voucher-row-903 .action-primary')
    await page.waitForFunction(() => window.__printHtml.includes('<!doctype html>'))
    const printed = await page.evaluate(() => window.__printHtml)
    check('打印主路径仍生成完整凭证', printed.includes('记账凭证') && printed.includes('销售收款') && printed.includes('3,000.00'))
  } else {
    check('所有原操作可通过分层菜单触发', false, '缺少更多菜单，无法执行交互回归')
  }
  check('凭证列表无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n凭证列表回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(`❌ 失败项：${failures.join(' | ')}`); process.exit(1) }
console.log('✅ 凭证列表操作、密度与筛选视图回归通过')
process.exit(0)
