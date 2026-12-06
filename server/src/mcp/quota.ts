/**
 * A35:MCP 调用配额(进程内、固定窗口)。
 *
 * MCP server 是长驻进程,一个失控的智能体可以不停调用把后端和数据库打满。
 * 这里按调用方(登录用户)限速,超限直接拒绝并告知重试时间。
 */

export interface QuotaOptions {
  /** 窗口内最大调用次数 */
  limit?: number
  /** 窗口长度(毫秒) */
  windowMs?: number
}

export interface QuotaDecision {
  allowed: boolean
  remaining: number
  retryAfterSec: number
}

export class McpQuota {
  private readonly limit: number
  private readonly windowMs: number
  private readonly hits = new Map<string, { count: number; resetAt: number }>()

  constructor(opts: QuotaOptions = {}) {
    this.limit = opts.limit ?? Number(process.env.MCP_QUOTA_PER_MINUTE || 60)
    this.windowMs = opts.windowMs ?? 60_000
  }

  check(key: string, now: number = Date.now()): QuotaDecision {
    const cur = this.hits.get(key)
    if (!cur || now >= cur.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs })
      return { allowed: true, remaining: this.limit - 1, retryAfterSec: 0 }
    }
    if (cur.count >= this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)),
      }
    }
    cur.count++
    return { allowed: true, remaining: this.limit - cur.count, retryAfterSec: 0 }
  }

  /** 清空(测试用) */
  reset(): void {
    this.hits.clear()
  }
}
