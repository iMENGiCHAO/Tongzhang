// 通知中心真实端到端:隔离、已读、深链、角标、375px。
import puppeteer from 'puppeteer-core'
const API='http://127.0.0.1:3100/api/v1', WEB='http://127.0.0.1:5199'
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
let passed=0; const failures=[]
const check=(n,ok,d='')=>{if(ok){passed++;console.log('  ✅ '+n)}else{failures.push(n);console.log('  ❌ '+n+' '+d)}}
const login=await (await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin@123'})})).json()
const H={Authorization:`Bearer ${login.data.accessToken}`,'Content-Type':'application/json'}
const list=await (await fetch(`${API}/notifications`,{headers:H})).json()
check('管理员看到本账套2条通知', list.code===0 && list.data?.length===2, JSON.stringify(list).slice(0,200))
const cnt=await (await fetch(`${API}/notifications/unread-count`,{headers:H})).json()
check('未读计数与列表未读数一致', cnt.data?.count===list.data.filter(x=>!x.readAt).length, JSON.stringify(cnt))
const other=await (await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'lisi',password:'Cash@123'})})).json()
const otherList=await (await fetch(`${API}/notifications`,{headers:{Authorization:`Bearer ${other.data.accessToken}`}})).json()
check('其他用户看不到管理员通知', otherList.code===0 && (otherList.data||[]).length===0, JSON.stringify(otherList).slice(0,160))
const nid=list.data[0].id
const read=await (await fetch(`${API}/notifications/${nid}/read`,{method:'POST',headers:H})).json()
const read2=await (await fetch(`${API}/notifications/${nid}/read`,{method:'POST',headers:H})).json()
check('标记已读幂等', read.data?.readAt && read2.data?.readAt===read.data.readAt, JSON.stringify({a:read.data?.readAt,b:read2.data?.readAt}))
const cross=await (await fetch(`${API}/notifications/${nid}/read`,{method:'POST',headers:{Authorization:`Bearer ${other.data.accessToken}`,'Content-Type':'application/json'}})).json()
check('他人标记管理员通知返回404', cross.code===40400, JSON.stringify(cross).slice(0,120))

const browser=await puppeteer.launch({executablePath:CHROME,headless:'new',args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1440,height:900}})
const errors=[]
try{
  const page=await browser.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`${WEB}/login`,{waitUntil:'domcontentloaded'})
  await page.evaluate(p=>{localStorage.setItem('fm_token',p.accessToken);localStorage.setItem('fm_refresh',p.refreshToken||'');localStorage.setItem('fm_user',JSON.stringify(p.user));localStorage.setItem('fm_tenants',JSON.stringify(p.tenants));localStorage.setItem('fm_tenant_id',String(p.currentTenantId))},login.data)
  await page.goto(`${WEB}/notifications`,{waitUntil:'networkidle2'})
  await page.waitForSelector('.notification-list',{visible:true,timeout:15000})
  const titles=await page.evaluate(()=>[...document.querySelectorAll('.ni-title')].map(e=>e.textContent?.trim()))
  check('通知页显示标题与时间',titles.length>=2 && titles.some(t=>t?.includes('待审核凭证')), titles.join('|'))
  const badge=await page.evaluate(()=>document.querySelector('.notification-badge')?.textContent?.trim()||'')
  check('头部未读角标显示', badge!=='' && /\d/.test(badge), badge)
  const unreadBtn=await page.evaluate(()=>{const el=[...document.querySelectorAll('.notification-item')].find(n=>n.className.includes('unread'));return el?!!el.querySelector('.ni-actions button'):false})
  check('未读通知有标为已读按钮',unreadBtn)
  await page.screenshot({path:'/Volumes/Time Machine/DEEPSEEK/TongzhangBooks/.worktrees/tongzhang-commercial-hardening/docs/screenshots/notification-desktop.png'})
  await page.setViewport({width:375,height:812})
  await new Promise(r=>setTimeout(r,700))
  const mobile=await page.evaluate(()=>({w:innerWidth,sw:document.documentElement.scrollWidth,titles:document.querySelectorAll('.ni-title').length}))
  check('375px通知列表无溢出且内容完整', mobile.sw<=mobile.w && mobile.titles>=2, JSON.stringify(mobile))
  await page.screenshot({path:'/Volumes/Time Machine/DEEPSEEK/TongzhangBooks/.worktrees/tongzhang-commercial-hardening/docs/screenshots/notification-mobile.png'})
  check('无运行时错误', errors.length===0, errors.slice(0,3).join('|'))
}finally{await browser.close()}
console.log(`\n通知中心端到端结果:${passed} / ${passed+failures.length}`)
if(failures.length){console.error(failures.join(' | '));process.exit(1)}
console.log('✅ 通知中心端到端通过')
process.exit(0)
