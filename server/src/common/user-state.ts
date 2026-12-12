/**
 * 用户状态缓存(A8):JwtAuthGuard 每次请求用它校验「账号当前是否仍启用」并刷新权限,
 * 禁用/撤权最迟 30 秒生效,管理员操作时可 invalidate 立即生效。
 *
 * 与 TokenBlacklist 同款模块级单例风格(main.ts 显式 init,绕过 tsx 构造器注入不稳问题)。
 * 查库失败向上抛出并由守卫 fail-closed;null 仅表示用户确实不存在。
 */
import { PrismaService } from '../prisma.service'

export interface UserStateEntry {
  status: number
  isSuper: boolean
  perms: string[]
  /** 当前仍被授权的账套;守卫据此拒绝已撤销账套的旧令牌 */
  tenantIds: number[]
  exp: number
}

interface InflightLookup {
  generation: number
  promise: Promise<UserStateEntry | null>
}

export class UserStateCache {
  private static cache = new Map<number, UserStateEntry>()
  private static inflight = new Map<number, InflightLookup>()
  private static generations = new Map<number, number>()
  private static prisma: PrismaService | null = null
  static TTL_MS = 30_000

  static init(prisma: PrismaService | null): void {
    this.prisma = prisma
  }

  /** 管理员禁用用户/调整角色后调用,立即失效缓存 */
  static invalidate(userId: number): void {
    this.cache.delete(userId)
    this.generations.set(userId, (this.generations.get(userId) ?? 0) + 1)
  }

  /** null 表示用户不存在;查库异常向上抛出,由调用方 fail-closed */
  static async get(userId: number): Promise<UserStateEntry | null> {
    const generation = this.generations.get(userId) ?? 0
    const hit = this.cache.get(userId)
    const now = Date.now()
    if (hit && hit.exp > now) return hit
    const pending = this.inflight.get(userId)
    if (pending && pending.generation === generation) return pending.promise

    const request = { generation, promise: undefined as unknown as Promise<UserStateEntry | null> }
    request.promise = (async (): Promise<UserStateEntry | null> => {
      try {
        if (!this.prisma) throw new Error('用户状态缓存未初始化')
        await Promise.resolve()
        const u = await this.prisma.user.findUnique({
          where: { id: userId },
          select: {
            status: true,
            isSuper: true,
            userRoles: { select: { role: { select: { permissions: true } } } },
            userTenants: { select: { tenantId: true } },
          },
        })
        if (!u) return null
        const entry: UserStateEntry = {
          status: u.status,
          isSuper: u.isSuper,
          perms: [...new Set(u.userRoles.flatMap((ur: any) => ur.role.permissions))],
          tenantIds: [...new Set((u.userTenants ?? []).map((ut: any) => ut.tenantId))],
          exp: Date.now() + this.TTL_MS,
        }
        if ((this.generations.get(userId) ?? 0) === generation) {
          this.cache.set(userId, entry)
        }
        return entry
      } finally {
        if (this.inflight.get(userId) === request) this.inflight.delete(userId)
      }
    })()
    this.inflight.set(userId, request)
    return request.promise
  }

  /** 启用与否;用户不存在按禁用处理,查库异常向上抛出 */
  static async isEnabled(userId: number): Promise<boolean> {
    const st = await this.get(userId)
    return st !== null && st.status === 1
  }
}
