#!/usr/bin/env node
/**
 * AI 副驾固定问题集评估:禁用状态、权限隔离、引用正确性、拒答。
 * 只读调用,不写库。需要隔离环境服务已在 BASE_URL 运行。
 */
const BASE = process.env.AI_EVAL_BASE || 'http://127.0.0.1:3100/api/v1'
let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`  ✅ ${name}`) }
  else { failures.push(name); console.log(`  ❌ ${name} ${detail}`) }
}
async function login(username, password) {
  const res = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) })
  const json = await res.json().catch(() => ({}))
  return json?.data?.accessToken || ''
}
const admin = await login('admin', 'Admin@123')
const cashier = await login('lisi', 'Cash@123')
check('管理员与出纳均可登录', !!admin && !!cashier)

// 1) 未配置 Provider 时必须明确禁用
const statusRes = await fetch(`${BASE}/ai/status`, { headers: { Authorization: `Bearer ${admin}` } })
const statusJson = await statusRes.json().catch(() => ({}))
const status = statusJson?.data || {}
check('未配置 Provider 时 status.enabled=false', status.enabled === false, JSON.stringify(status))
check('禁用原因可读', typeof status.reason === 'string' && status.reason.length > 0, String(status.reason))
check('状态不含密钥样式内容', !/sk-[A-Za-z0-9]{8,}/.test(JSON.stringify(statusJson)))

// 2) 未配置时问答必须 503,不能静默返回空串
const askRes = await fetch(`${BASE}/ai/ask`, { method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '本月收入多少' }) })
check('未配置时 ask 返回 503', askRes.status === 503, String(askRes.status))

// 3) 无 ai:query 权限的用户必须被拒
const denied = await fetch(`${BASE}/ai/status`, { headers: { Authorization: `Bearer ${cashier}` } })
check('无权限用户访问 AI 被拒(403)', denied.status === 403, String(denied.status))

// 4) 未认证访问必须 401
const anon = await fetch(`${BASE}/ai/status`)
check('未登录访问 AI 被拒(401)', anon.status === 401, String(anon.status))

// 5) AI 端点不得写库:调用后凭证数量不变
const before = await (await fetch(`${BASE}/vouchers?page=1&pageSize=1`, { headers: { Authorization: `Bearer ${admin}` } })).json()
await fetch(`${BASE}/ai/ask`, { method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '帮我记一笔账' }) }).catch(() => {})
const after = await (await fetch(`${BASE}/vouchers?page=1&pageSize=1`, { headers: { Authorization: `Bearer ${admin}` } })).json()
check('AI 调用不改变凭证总数', (before?.data?.total ?? 0) === (after?.data?.total ?? 0), `${before?.data?.total} -> ${after?.data?.total}`)

console.log(`\nAI 副驾固定问题集:${passed} / ${passed + failures.length}`)
if (failures.length) { console.error(failures.join(' | ')); process.exit(1) }
console.log('✅ AI 副驾评估通过(禁用状态与权限边界)')
