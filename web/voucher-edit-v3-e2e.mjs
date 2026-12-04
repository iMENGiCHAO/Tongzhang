// 凭证编辑 v3：桌面分录+附件侧栏、移动同模型编辑、固定平衡与失败恢复
import puppeteer from 'puppeteer-core'
import { writeFileSync } from 'node:fs'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WEB = process.env.WEB_URL || 'http://127.0.0.1:5173'
const API = process.env.API_BASE_URL || 'http://127.0.0.1:3100/api/v1'
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c62600100000500010d0a2db40000000049454e44ae426082', 'hex')
writeFileSync('/tmp/mobile-receipt.png', PNG)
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

const subjects = [
  { id: 1, code: '100201', name: '银行存款', parentId: null, category: 1, direction: 'D', isLeaf: true, status: 1, assist: { partner: true, department: true, project: true } },
  { id: 2, code: '6001', name: '主营业务收入', parentId: null, category: 5, direction: 'C', isLeaf: true, status: 1, assist: null },
  { id: 3, code: '100202', name: '招商银行', parentId: null, category: 1, direction: 'D', isLeaf: true, status: 1, assist: { partner: true, department: true, project: true } },
]
const detail = {
  id: 903, word: '记', no: 3, date: '2026-02-03', periodId: 2, memo: '移动测试', attachmentCount: 1,
  attachments: [{ id: 77, fileName: 'existing.pdf', fileSize: 2048 }],
  entries: [
    { id: 1, summary: '原摘要', subjectId: 1, debit: 100, credit: 0, partnerId: 11, departmentId: 21, projectId: 31, settleType: '转账', settleNo: 'OLD' },
    { id: 2, summary: '收入', subjectId: 2, debit: 0, credit: 100, partnerId: null, departmentId: null, projectId: null, settleType: null, settleNo: null },
  ],
}
let failNextSave = false
let savedPayload = null
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  defaultViewport: { width: 1280, height: 900 },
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
    const path = new URL(request.url()).pathname
    const method = request.method()
    const json = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) })
    if (path === '/api/v1/subjects/tree') return json({ code: 0, data: { list: subjects, tree: [] } })
    if (path === '/api/v1/partners') return json({ code: 0, data: { list: [{ id: 11, name: '原客户' }, { id: 12, name: '移动客户' }], total: 2 } })
    if (path === '/api/v1/departments') return json({ code: 0, data: [{ id: 21, name: '原部门' }, { id: 22, name: '移动部门' }] })
    if (path === '/api/v1/projects') return json({ code: 0, data: [{ id: 31, name: '原项目' }, { id: 32, name: '移动项目' }] })
    if (path === '/api/v1/vouchers/903' && method === 'GET') return json({ code: 0, data: detail })
    if (path === '/api/v1/vouchers/903' && method === 'PUT') {
      savedPayload = request.postData() ? JSON.parse(request.postData()) : null
      if (failNextSave) { failNextSave = false; return json({ code: 500, message: '模拟保存失败' }, 500) }
      return json({ code: 0, data: { id: 903 } })
    }
    if (path === '/api/v1/vouchers/903/attachments' && method === 'POST') {
      return json({ code: 0, data: { id: 78, fileName: 'mobile-receipt.png', fileSize: PNG.length } }, 201)
    }
    if (path === '/api/v1/vouchers') return json({ code: 0, data: { list: [], total: 0 } })
    await request.continue()
  })
  await page.goto(`${WEB}/`, { waitUntil: 'domcontentloaded' })
  await page.evaluate((payload) => {
    localStorage.setItem('fm_token', payload.accessToken)
    localStorage.setItem('fm_refresh', payload.refreshToken || '')
    localStorage.setItem('fm_user', JSON.stringify(payload.user))
    localStorage.setItem('fm_tenants', JSON.stringify(payload.tenants))
    localStorage.setItem('fm_tenant_id', String(payload.currentTenantId))
    sessionStorage.removeItem('fm_voucher_copy')
  }, login.data)

  for (const width of [1280, 1440]) {
    await page.setViewport({ width, height: 900 })
    await page.goto(`${WEB}/vouchers/903/edit`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.entry-table', { visible: true })
    const desktop = await page.evaluate(() => {
      const scroller = document.querySelector('.entry-scroll')
      const attachment = document.querySelector('.attachment-panel')
      return {
        workspace: !!document.querySelector('.entry-workspace'),
        attachment: !!attachment,
        viewport: innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        clientWidth: scroller?.clientWidth || 0,
        scrollWidth: scroller?.scrollWidth || 0,
        settlement: document.querySelector('.entry-table')?.textContent?.includes('结算方式') || false,
        fixedOperation: [...document.querySelectorAll('.entry-table .el-table__header-wrapper th')].some((cell) => cell.textContent?.trim() === '操作' && ['sticky', 'fixed'].includes(getComputedStyle(cell).position)),
      }
    })
    check(`${width}px 分录与附件侧栏同区且表格可滚动`, desktop.workspace && desktop.attachment && desktop.scrollWidth > desktop.clientWidth && desktop.settlement && desktop.fixedOperation, JSON.stringify(desktop))
    check(`${width}px 无页面级横向溢出`, desktop.pageWidth <= desktop.viewport, JSON.stringify(desktop))
  }

  await page.goto(`${WEB}/vouchers/new`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.entry-workspace')
  const newColumns = await page.$eval('.entry-workspace', (element) => getComputedStyle(element).gridTemplateColumns)
  check('新建无附件时分录使用完整宽度', newColumns.split(' ').length === 1, newColumns)

  await page.setViewport({ width: 375, height: 812 })
  await page.goto(`${WEB}/vouchers/903/edit`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.voucher-edit')
  const mobile = await page.evaluate(() => ({
    cards: document.querySelectorAll('.mobile-entry-card').length,
    tableVisible: !!document.querySelector('.entry-table')?.offsetParent,
    attachment: !!document.querySelector('.attachment-panel'),
    totalsPosition: getComputedStyle(document.querySelector('.totals-bar')).position,
    pageWidth: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }))
  check('375px 使用可编辑分录卡片和附件区', mobile.cards === 2 && !mobile.tableVisible && mobile.attachment, JSON.stringify(mobile))
  check('375px 平衡保存区固定且无横向溢出', mobile.totalsPosition === 'fixed' && mobile.pageWidth <= mobile.viewport, JSON.stringify(mobile))

  async function selectOption(selector, text) {
    await page.$eval(selector, (element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }))
    await page.click(selector)
    await page.waitForFunction((label) => [...document.querySelectorAll('.el-select-dropdown__item')].some((item) => item.offsetParent !== null && item.textContent?.trim() === label), { timeout: 5000 }, text).catch(async () => {
      const visible = await page.evaluate(() => [...document.querySelectorAll('.el-select-dropdown__item')].filter((item) => item.offsetParent !== null).map((item) => item.textContent?.trim()))
      throw new Error(`下拉选项 ${text} 未出现，当前可见：${visible.join(' | ')}`)
    })
    await page.evaluate((label) => {
      const option = [...document.querySelectorAll('.el-select-dropdown__item')].find((item) => item.offsetParent !== null && item.textContent?.trim() === label)
      option?.click()
    }, text)
  }
  async function replaceInput(selector, value) {
    await page.$eval(selector, (element) => { element.focus(); element.select() })
    await page.type(selector, value)
  }

  if (await page.$('.mobile-entry-card')) {
    await page.click('.mobile-add-entry')
    check('移动端新增分录复用 entries', await page.$$eval('.mobile-entry-card', (cards) => cards.length === 3))
    await page.click('#mobile-entry-2 .mobile-remove-entry')
    check('移动端删除分录复用 entries', await page.$$eval('.mobile-entry-card', (cards) => cards.length === 2))

    await replaceInput('#mobile-entry-0 input[placeholder="本行摘要(可联想)"]', '移动编辑摘要')
    await selectOption('#mobile-entry-0 .subject-select', '100202 招商银行')
    await selectOption('#mobile-entry-0 .partner-select', '移动客户')
    await selectOption('#mobile-entry-0 .department-select', '移动部门')
    await selectOption('#mobile-entry-0 .project-select', '移动项目')
    await selectOption('#mobile-entry-0 .settle-type-select', '电汇')
    await replaceInput('#mobile-entry-0 input[placeholder="票据号"]', 'MOB001')
    await replaceInput('#mobile-entry-0 .mobile-debit input', '120')
    await replaceInput('#mobile-entry-1 .mobile-credit input', '120')
    const totals = await page.$eval('.totals-bar', (element) => {
      const rect = element.getBoundingClientRect()
      return { text: element.textContent || '', top: rect.top, bottom: rect.bottom, viewport: innerHeight }
    })
    check('编辑后差额与保存区始终在当前视口', totals.text.includes('差额') && totals.text.includes('0.00') && totals.top >= 0 && totals.bottom <= totals.viewport, JSON.stringify(totals))

    const fileInput = await page.$('.attachment-panel input[type="file"]')
    check('移动附件上传入口可用', !!fileInput)
    if (fileInput) {
      await fileInput.uploadFile('/tmp/mobile-receipt.png')
      await page.waitForFunction(() => document.querySelector('.attachment-panel')?.textContent?.includes('mobile-receipt.png'))
      check('移动附件上传后进入同一附件列表', true)
    }

    await page.evaluate(() => {
      const main = document.querySelector('.main')
      if (main) main.scrollTo(0, main.scrollHeight)
    })
    await page.waitForFunction(() => {
      const main = document.querySelector('.main')
      return main && main.scrollTop + main.clientHeight >= main.scrollHeight - 1
    }, { timeout: 4000 })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
    const clearance = await page.evaluate(() => {
      const last = document.querySelector('.mobile-entry-card:last-child')?.getBoundingClientRect()
      const totals = document.querySelector('.totals-bar')?.getBoundingClientRect()
      const editor = document.querySelector('.voucher-edit')
      const attachment = document.querySelector('.attachment-panel')?.getBoundingClientRect()
      return {
        lastBottom: last?.bottom || 0,
        totalsTop: totals?.top || 0,
        paddingBottom: editor ? getComputedStyle(editor).paddingBottom : '',
        scrollY,
        scrollHeight: document.documentElement.scrollHeight,
        viewport: innerHeight,
        attachment: attachment ? { top: attachment.top, bottom: attachment.bottom } : null,
      }
    })
    check('固定平衡保存区不遮挡最后一条分录', clearance.lastBottom <= clearance.totalsTop + 1, JSON.stringify(clearance))

    failNextSave = true
    await page.click('.totals-actions button[type="submit"], .totals-actions .save-voucher')
    await page.waitForSelector('.save-error', { visible: true })
    const saveFailure = await page.$eval('.save-error', (element) => {
      const rect = element.getBoundingClientRect()
      return { text: element.textContent || '', top: rect.top, bottom: rect.bottom, viewport: innerHeight }
    })
    check('保存失败在固定视口内提示且保留分录', saveFailure.text.includes('保存失败') && saveFailure.top >= 0 && saveFailure.bottom <= saveFailure.viewport && (await page.$eval('#mobile-entry-0 input[placeholder="本行摘要(可联想)"]', (element) => element.value === '移动编辑摘要')), JSON.stringify(saveFailure))

    await page.click('.totals-actions .save-voucher')
    await page.waitForFunction(() => location.pathname === '/vouchers')
    check('移动编辑保存成功返回列表', !!savedPayload)
    check('PUT 负载包含同模型全部字段', savedPayload?.entries?.[0]?.summary === '移动编辑摘要' && savedPayload.entries[0].subjectId === 3 && savedPayload.entries[0].debit === 120 && savedPayload.entries[1].credit === 120 && savedPayload.entries[0].partnerId === 12 && savedPayload.entries[0].departmentId === 22 && savedPayload.entries[0].projectId === 32 && savedPayload.entries[0].settleType === '电汇' && savedPayload.entries[0].settleNo === 'MOB001' && savedPayload.attachmentCount === 2, JSON.stringify(savedPayload))
  } else {
    check('移动端完整编辑上传与保存流程', false, '缺少移动分录卡片')
  }
  check('凭证编辑无未处理运行时错误', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
}
console.log(`\n凭证编辑回归结果：${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(`❌ 失败项：${failures.join(' | ')}`); process.exit(1) }
console.log('✅ 凭证编辑桌面与移动完整流程通过')
process.exit(0)
