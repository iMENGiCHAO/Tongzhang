/**
 * 登录限流(A29):
 *  - 计数键从「仅用户名」改为「IP + 用户名」,同一 IP 换用户名暴力尝试也会累计;
 *  - 增加 IP 级总量上限,防同 IP 字典枚举;
 *  - IP/用户计数均按固定窗口衰减,锁到期清桶;
 *  - 失败文案统一为「用户名或密码错误」,不泄露剩余尝试次数(可被用于枚举有效用户名)。
 *
 * 仍是进程内实现(单机部署;多实例需共享存储,如 Redis——接口已按可替换设计)。
 */
export const LOGIN_FAILED_MESSAGE = '用户名或密码错误'
export const LOGIN_USER_LOCK_MESSAGE = '登录失败次数过多,请稍后再试'
export const LOGIN_IP_LOCK_MESSAGE = '请求过于频繁,请稍后再试'

const USER_FAIL_LOCK = 5
const USER_LOCK_MS = 30 * 60 * 1000
const USER_WINDOW_MS = 30 * 60 * 1000

interface Rec {
  count: number
  lockedUntil: number
  windowStart: number
}

export class LoginThrottle {
  static attempts = new Map<string, Rec>()
  static ipFailures = new Map<string, Rec>()
  /** 同一 IP 在滑动窗口内允许的最大失败次数,超过即锁 IP */
  static IP_FAIL_LIMIT = 30
  static IP_LOCK_MS = 10 * 60 * 1000
  static IP_WINDOW_MS = 10 * 60 * 1000

  static key(ip: string, username: string): string {
    return `${ip}|${username}`
  }

  /** 返回剩余锁定秒数;null = 未锁定。ip 锁优先(文案不区分,防枚举) */
  static checkLocked(ip: string, username: string, now = Date.now()): number | null {
    const ipRec = this.ipFailures.get(ip)
    if (ipRec?.lockedUntil && ipRec.lockedUntil > now) {
      return Math.ceil((ipRec.lockedUntil - now) / 1000)
    }
    if (ipRec?.lockedUntil) {
      this.ipFailures.delete(ip)
    }
    const rec = this.attempts.get(this.key(ip, username))
    if (rec?.lockedUntil && rec.lockedUntil > now) {
      return Math.ceil((rec.lockedUntil - now) / 1000)
    }
    if (rec?.lockedUntil) {
      this.attempts.delete(this.key(ip, username))
    }
    return null
  }

  static recordFailure(ip: string, username: string, now = Date.now()): void {
    // 用户级:固定窗口内 5 次失败锁 30 分钟
    const k = this.key(ip, username)
    const existing = this.attempts.get(k)
    const rec: Rec =
      !existing || now - existing.windowStart >= USER_WINDOW_MS
        ? { count: 1, lockedUntil: 0, windowStart: now }
        : { ...existing, count: existing.count + 1 }
    if (rec.count >= USER_FAIL_LOCK) rec.lockedUntil = now + USER_LOCK_MS
    this.attempts.set(k, rec)

    // IP 级:固定窗口内失败超限锁 IP(换用户名也无法绕过)
    const ipRec = this.ipFailures.get(ip)
    const cur: Rec =
      !ipRec || now - ipRec.windowStart >= this.IP_WINDOW_MS
        ? { count: 1, lockedUntil: 0, windowStart: now }
        : { ...ipRec, count: ipRec.count + 1 }
    if (cur.count >= this.IP_FAIL_LIMIT) cur.lockedUntil = now + this.IP_LOCK_MS
    this.ipFailures.set(ip, cur)
  }

  /** 登录成功清掉该 IP 桶及当前用户组合的失败记录 */
  static clear(ip: string, username: string): void {
    this.attempts.delete(this.key(ip, username))
    this.ipFailures.delete(ip)
  }

  static reset(): void {
    this.attempts.clear()
    this.ipFailures.clear()
  }
}
