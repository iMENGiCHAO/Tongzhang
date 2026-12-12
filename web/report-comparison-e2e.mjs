// 报表对比真实端到端:接口带 comparison、页面显示差异列、导出同源、移动端无溢出。
import puppeteer from 'puppeteer-core'
const API='http://127.0.0.1:3100/api/v1', WEB='http://127.0.0.1:5199'
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
let passed=0; const failures=[]
const check=(n,ok,d='')=>{if(ok){passed++;console.log('  ✅ '+n)}else{failures.push(n);console.log('  ❌ '+n+' '+d)}}
const login=await (await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin@123'})})).json()
const H={Authorization:`Bearer ${login.data.accessToken}`,'Content-Type':'application/json'}
const periods=await (await fetch(`${API}/periods`,{headers:H})).json()
const list=periods.data?.list||[]
const target=list.find(p=>p.status===2)||list[list.length-1]
if(!target)throw new Error('无可用期间')
for(const mode of ['yoy','mom']){
  const r=await (await fetch(`${API}/reports/income?periodId=${target.id}&compare=${mode}`,{headers:H})).json()
  check(`${mode} 接口返回 comparison 与 compareMode`, r.code===0 && r.data?.comparison && r.data?.compareMode===mode, JSON.stringify(r).slice(0,200))
}
const bad=await (await fetch(`${API}/reports/income?periodId=${target.id}&compare=drop`,{headers:H})).json()
check('非法 compare 值不产生对比', bad.code===0 && bad.data?.compareMode===null, JSON.stringify(bad).slice(0,200))

const browser=await puppeteer.launch({executablePath:CHROME,headless:'new',args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1440,height:900}})
const errors=[]
try{
  const page=await browser.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`${WEB}/login`,{waitUntil:'domcontentloaded'})
  await page.evaluate(p=>{localStorage.setItem('fm_token',p.accessToken);localStorage.setItem('fm_refresh',p.refreshToken||'');localStorage.setItem('fm_user',JSON.stringify(p.user));localStorage.setItem('fm_tenants',JSON.stringify(p.tenants));localStorage.setItem('fm_tenant_id',String(p.currentTenantId))},login.data)
  await page.goto(`${WEB}/reports/income`,{waitUntil:'networkidle2'})
  await page.waitForSelector('.is-table',{visible:true,timeout:20000})
  await page.evaluate(()=>[...document.querySelectorAll('.compare-switch .el-radio-button')].find(e=>e.textContent?.includes('同比'))?.click())
  await page.waitForFunction(()=>[...document.querySelectorAll('.is-table th .cell')].some(e=>e.textContent?.trim()==='对比期'),{timeout:15000})
  const heads=await page.evaluate(()=>[...document.querySelectorAll('.is-table th .cell')].map(e=>e.textContent?.trim()))
  check('页面显示对比期/差异额/差异率三列', ['对比期','差异额','差异率'].every(h=>heads.includes(h)), heads.join('|'))
  const firstRow=await page.evaluate(()=>{const tr=document.querySelector('.is-table .el-table__body tbody tr');return tr?[...tr.querySelectorAll('td .cell')].map(e=>e.textContent?.trim()):[]})
  check('对比行有真实数值或—占位', firstRow.length>=6 && firstRow.some(v=>v&&v!==''), firstRow.join('|'))
  await page.screenshot({path:'/Volumes/Time Machine/DEEPSEEK/TongzhangBooks/.worktrees/tongzhang-commercial-hardening/docs/screenshots/report-comparison-desktop.png'})
  const xls=await fetch(`${API}/reports/income?periodId=${target.id}&compare=yoy&format=xlsx`,{headers:H})
  check('导出xlsx返回二进制流', xls.status===200 && (xls.headers.get('content-type')||'').includes('spreadsheet'), xls.status+' '+(xls.headers.get('content-type')||''))
  await page.setViewport({width:375,height:812})
  await new Promise(r=>setTimeout(r,600))
  const mobile=await page.evaluate(()=>({w:innerWidth,sw:document.documentElement.scrollWidth}))
  check('375px对比报表无整页横向溢出', mobile.sw<=mobile.w, JSON.stringify(mobile))
  await page.screenshot({path:'/Volumes/Time Machine/DEEPSEEK/TongzhangBooks/.worktrees/tongzhang-commercial-hardening/docs/screenshots/report-comparison-mobile.png'})
  check('无运行时错误', errors.length===0, errors.slice(0,3).join('|'))
}finally{await browser.close()}
console.log(`\n报表对比端到端结果:${passed} / ${passed+failures.length}`)
if(failures.length){console.error(failures.join(' | '));process.exit(1)}
console.log('✅ 报表对比端到端通过')
process.exit(0)
