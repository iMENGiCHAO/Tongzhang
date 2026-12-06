import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderPrometheus, readPersistedMetrics, writePersistedMetrics } from './metrics'

/**
 * A38:监控指标只在进程内,重启即丢,且没有任何可供外部采集的输出。
 * 修法:指标快照落盘(重启可恢复)+ 提供 Prometheus 文本输出供上报与告警。
 */

test('A38:指标快照写盘后能被重新读回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-metrics-'))
  const file = join(dir, 'metrics.json')
  writePersistedMetrics(file, { requestsTotal: 42, requestsSlow: 3, inFlight: 1, startedAt: '2026-12-06T00:00:00.000Z' })
  const back = readPersistedMetrics(file)
  assert.equal(back?.requestsTotal, 42)
  assert.equal(back?.requestsSlow, 3)
})

test('A38:快照文件不存在或损坏时返回 null(不抛异常)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-metrics-'))
  assert.equal(readPersistedMetrics(join(dir, 'missing.json')), null)
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, '{not json')
  assert.equal(readPersistedMetrics(bad), null)
})

test('A38:Prometheus 文本包含请求计数与慢请求计数', () => {
  const text = renderPrometheus({ requestsTotal: 10, requestsSlow: 2, inFlight: 1, startedAt: '2026-12-06T00:00:00.000Z' })
  assert.ok(text.includes('http_requests_total 10'))
  assert.ok(text.includes('http_requests_slow_total 2'))
  assert.ok(text.includes('# TYPE'))
})
