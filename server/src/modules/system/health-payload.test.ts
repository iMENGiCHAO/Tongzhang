import test from 'node:test'
import assert from 'node:assert/strict'
import { publicHealthPayload, detailHealthPayload } from './health-payload'

/**
 * A33:公开的 /health 泄露 pid、Node 版本、内存占用、累计请求量。
 * 修法:公开端点只返回最小健康状态;运行细节与指标移到需要权限的详情端点。
 */

test('A33:公开健康载荷不含 pid/node/内存/请求计数', () => {
  const payload = publicHealthPayload({ dbOk: true })
  const text = JSON.stringify(payload)
  for (const leak of ['pid', 'node', 'memMB', 'heapMB', 'requestsTotal', 'requestsSlow', 'inFlight', 'uptimeSec']) {
    assert.equal(text.includes(leak), false, `公开健康响应泄露了 ${leak}`)
  }
  assert.equal(payload.status, 'ok')
})

test('A33:数据库不可用时公开载荷标记为 degraded', () => {
  assert.equal(publicHealthPayload({ dbOk: false }).status, 'degraded')
})

test('A33:详情载荷保留运行指标(供有权限的运维查看)', () => {
  const payload = detailHealthPayload({ dbOk: true, dbMs: 3 })
  assert.ok(payload.runtime)
  assert.ok(payload.metrics)
  assert.equal(payload.db?.ok, true)
})
