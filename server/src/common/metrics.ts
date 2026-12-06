import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 进程级轻量观测指标(单机够用):
 * - 请求计数/慢请求数(health 端点暴露)
 * - 访问日志结构化一行 JSON(NODE_ENV=production 时也保留,便于采集)
 */
export const metrics = {
  requestsTotal: 0,
  requestsSlow: 0,
  inFlight: 0,
  startedAt: new Date().toISOString(),
};

/** A38:指标快照结构(可持久化) */
export interface MetricsSnapshot {
  requestsTotal: number
  requestsSlow: number
  inFlight: number
  startedAt: string
}

/** A38:把当前指标取成快照 */
export function snapshotMetrics(): MetricsSnapshot {
  return {
    requestsTotal: metrics.requestsTotal,
    requestsSlow: metrics.requestsSlow,
    inFlight: metrics.inFlight,
    startedAt: metrics.startedAt,
  }
}

/** A38:把快照写盘(重启不丢) */
export function writePersistedMetrics(file: string, snap: MetricsSnapshot): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(snap), 'utf8')
  } catch {
    // 落盘失败不影响业务
  }
}

/** A38:读回快照;文件缺失或损坏返回 null */
export function readPersistedMetrics(file: string): MetricsSnapshot | null {
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      requestsTotal: Number(parsed.requestsTotal) || 0,
      requestsSlow: Number(parsed.requestsSlow) || 0,
      inFlight: Number(parsed.inFlight) || 0,
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

/** A38:Prometheus 文本输出(供采集与告警使用) */
export function renderPrometheus(snap: MetricsSnapshot): string {
  return [
    '# HELP http_requests_total 累计 HTTP 请求数',
    '# TYPE http_requests_total counter',
    `http_requests_total ${snap.requestsTotal}`,
    '# HELP http_requests_slow_total 累计慢请求数',
    '# TYPE http_requests_slow_total counter',
    `http_requests_slow_total ${snap.requestsSlow}`,
    '# HELP http_in_flight 当前在途请求数',
    '# TYPE http_in_flight gauge',
    `http_in_flight ${snap.inFlight}`,
    '# HELP process_uptime_seconds 进程运行时长(秒)',
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${Math.round(process.uptime())}`,
    '',
  ].join('\n')
}

/** A38:默认快照文件位置(可用 METRICS_FILE 覆盖) */
export function metricsFilePath(): string {
  return process.env.METRICS_FILE || join(process.cwd(), 'metrics', 'metrics.json')
}

/**
 * A38:启动指标持久化 —— 启动时恢复上次计数,此后每 60 秒落盘一次。
 * 定时器 unref,不会阻止进程退出;落盘失败只记日志不影响业务。
 */
export function initMetricsPersistence(): void {
  const file = metricsFilePath()
  const restored = readPersistedMetrics(file)
  if (restored) {
    metrics.requestsTotal = restored.requestsTotal
    metrics.requestsSlow = restored.requestsSlow
    metrics.startedAt = restored.startedAt
  }
  if (metricsPersistenceTimer) return
  metricsPersistenceTimer = setInterval(() => {
    writePersistedMetrics(file, snapshotMetrics())
  }, 60_000)
  metricsPersistenceTimer.unref?.()
}

let metricsPersistenceTimer: ReturnType<typeof setInterval> | null = null

export interface AccessLogLine {
  t: string;
  m: string;
  p: string;
  s: number;
  ms: number;
  slow?: 1;
}

// A38:模块加载即启动持久化(不依赖 main.ts,避免与其它改动耦合)
if (process.env.NODE_ENV !== 'test') initMetricsPersistence()
