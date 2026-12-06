/**
 * A33:健康检查响应的最小化拆分。
 *
 * 公开 /health 原来返回 pid、Node 版本、内存占用、累计请求量等运行细节,
 * 任何人都能免鉴权读取。这里把公开载荷压到最小:只有状态与时间戳;
 * 运行细节与指标改由需要权限的详情端点提供。
 */

export interface HealthDbState {
  ok: boolean
  ms?: number
}

/** 公开端点载荷:不含任何运行细节 */
export function publicHealthPayload(db: { dbOk: boolean }): {
  status: 'ok' | 'degraded'
  ts: string
} {
  return {
    status: db.dbOk ? 'ok' : 'degraded',
    ts: new Date().toISOString(),
  }
}

/** 详情端点载荷:运行细节与指标(需权限) */
export function detailHealthPayload(db: { dbOk: boolean; dbMs?: number }): Record<string, unknown> {
  const { metrics } = require('../../common/metrics') as typeof import('../../common/metrics')
  return {
    status: db.dbOk ? 'ok' : 'degraded',
    ts: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    db: { ok: db.dbOk, ms: db.dbMs ?? 0 },
    runtime: {
      pid: process.pid,
      node: process.version,
      memMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heapMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
    },
    metrics: {
      requestsTotal: metrics.requestsTotal,
      requestsSlow: metrics.requestsSlow,
      inFlight: metrics.inFlight,
    },
    version: '1.0.0',
  }
}
