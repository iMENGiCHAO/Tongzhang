import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { API_PREFIX, buildProbeUrl, judgeProbe } from './health-probe'

const HEALTH_VUE = fileURLToPath(new URL('../views/system/Health.vue', import.meta.url))

test('A12 探测 URL:统一补 /api/v1 前缀', () => {
  assert.equal(API_PREFIX, '/api/v1')
  assert.equal(buildProbeUrl('/health'), '/api/v1/health')
  assert.equal(buildProbeUrl('health'), '/api/v1/health')
  assert.equal(buildProbeUrl('/tenants/current'), '/api/v1/tenants/current')
  // 已带前缀的不重复拼
  assert.equal(buildProbeUrl('/api/v1/health'), '/api/v1/health')
  // 绝对地址原样返回
  assert.equal(buildProbeUrl('http://127.0.0.1:3100/api/v1/health'), 'http://127.0.0.1:3100/api/v1/health')
})

test('A12 判定:返回 HTML(index.html 兜底)一律判失败,不能假通过', () => {
  const html = '<!DOCTYPE html><html><head><title>Financial</title></head><body></body></html>'
  const verdict = judgeProbe({ httpStatus: 200, bodyText: html, byteLength: html.length })
  assert.equal(verdict.ok, false)
  assert.match(verdict.reason, /HTML/)
})

test('A12 判定:非 JSON 响应一律判失败', () => {
  const verdict = judgeProbe({ httpStatus: 200, bodyText: 'OK', byteLength: 2 })
  assert.equal(verdict.ok, false)
  assert.match(verdict.reason, /非 JSON/)
})

test('A12 判定:JSON 业务成功(code=0)才通过', () => {
  const ok = judgeProbe({ httpStatus: 200, bodyText: JSON.stringify({ code: 0, message: 'ok', data: { db: true } }), byteLength: 40 })
  assert.equal(ok.ok, true)
  const bad = judgeProbe({ httpStatus: 200, bodyText: JSON.stringify({ code: 401, message: '未登录' }), byteLength: 30 })
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /未登录/)
})

test('A12 判定:HTTP 非 2xx 一律失败', () => {
  const verdict = judgeProbe({ httpStatus: 404, bodyText: JSON.stringify({ code: 404 }), byteLength: 18 })
  assert.equal(verdict.ok, false)
  assert.match(verdict.reason, /404/)
})

test('A12 判定:导出接口按字节数判定,且 JSON 响应不算导出成功', () => {
  const good = judgeProbe({ httpStatus: 200, bodyText: 'PK\u0003\u0004binary', byteLength: 20480, expectSize: 1024 })
  assert.equal(good.ok, true)
  const small = judgeProbe({ httpStatus: 200, bodyText: 'PK', byteLength: 2, expectSize: 1024 })
  assert.equal(small.ok, false)
  const jsonInstead = judgeProbe({ httpStatus: 200, bodyText: JSON.stringify({ code: 0 }), byteLength: 12, expectSize: 1024 })
  assert.equal(jsonInstead.ok, false)
})

test('A12 契约:健康检查页必须走统一的 URL 拼装与判定', () => {
  const src = readFileSync(HEALTH_VUE, 'utf8')
  assert.match(src, /buildProbeUrl/)
  assert.match(src, /judgeProbe/)
})
