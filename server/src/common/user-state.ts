/**
 * 用户状态缓存(A8):JwtAuthGuard 每次请求用它校验「账号当前是否仍启用」并刷新权限,
 * 禁用/撤权最迟 30 秒生效,管理员操作时可 invalidate 立即生效。
 *
 * 与 TokenBlacklist 同款模块级单例风格(main.ts 显式 init,绕过 tsx 构造器注入不稳问题)。
 * 查库失败返回 null:调用方降级放行(数据库故障时全站本就不可用,不额外放大故障面)。
 */
import { PrismaService } from '../prisma.service'

export interface UserStateEntry {
  status: number
  perms: string[]
  exp: number
}

export class UserStateCache {
  private static cache = new Map<number, UserStateEntry>()
  private static inflight = new Map<number, Promise<UserStateEntry | null>>()
  private static prisma: PrismaService | null = null
  static TTL_MS = 30_000

  static init(prisma: PrismaService | null): void {
    this.prisma = prisma
  }

  /** 管理员禁用用户/调整角色后调用,立即失效缓存 */
  static invalidate(userId: number): void {
    this.cache.delete(userId)
  }

  /** null 表示查询失败(降级);成功返回当前状态与权限 */
  static async get(userId: number): Promise<UserStateEntry | null> {
    const hit = this.cache.get(userId)
    const now = Date.now()
    if (hit && hit.exp > now) return hit
    const pending = this.inflight.get(userId)
    if (pending) return pending
    const p = (async (): Promise<UserStateEntry | null> => {
      try {
        if (!this.prisma) return null
        const u = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { status: true, userRoles: { select: { role: { select: { permissions: true } } } } },
        })
        if (!u) return null
        const entry: UserStateEntry = {
          status: u.status,
          perms: [...new Set(u.userRoles.flatMap((ur: any) => ur.role.permissions))],
          exp: Date.now() + this.TTL_MS,
        }
        this.cache.set(userId, entry)
        return entry
      } catch {
        return null
      } finally {
        this.inflight.delete(userId)
      }
    })()
    this.inflight.set(userId, p)
    return p
  }

  /** 启用与否;查库失败(null)按放行处理,不放大故障 */
  static async isEnabled(userId: number): Promise<boolean> {
    const st = await this.get(userId)
    if (st === null) return true
    return st.status === 1
  }
}
