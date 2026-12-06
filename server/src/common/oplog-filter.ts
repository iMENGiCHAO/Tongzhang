/**
 * A1:操作日志查询的账套隔离过滤(A2 随本项闭环——自定义角色持 system:log 时同样只能看本账套)。
 *
 * 规则:
 *  - 默认只看当前账套(req.user.tid);
 *  - 外部传入的 tenantId 对非超管一律忽略,防越权查看其它账套操作明细;
 *  - 超管可显式 scope=all 看全局视图,或显式指定 tenantId 看指定账套。
 */

export interface LogActor {
  tid: number
  isSuper: boolean
}

export interface LogQuery {
  page?: number
  pageSize?: number
  username?: string
  keyword?: string
  from?: string
  to?: string
  /** 超管专用:all = 不限账套 */
  scope?: string
  /** 超管专用:指定账套 id */
  tenantId?: number | string
}

/** 严格解析账套 id:只接受正整数字符串或整数,拒绝 abc/-1/小数。 */
function parseTenantId(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 ? value : undefined
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined
}

export function buildLogWhere(q: LogQuery, actor: LogActor): Record<string, unknown> {
  const where: Record<string, unknown> = {
    ...(q.username ? { username: { contains: q.username } } : {}),
    ...(q.keyword ? { action: { contains: q.keyword } } : {}),
    ...(q.from || q.to
      ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(`${q.to}T23:59:59`) } : {}) } }
      : {}),
  }
  // 账套隔离:非超管恒等于当前账套;超管默认当前账套,可显式切换
  if (actor.isSuper) {
    if (q.scope === 'all') {
      // 全局视图:不按账套过滤
    } else {
      const tenantId = parseTenantId(q.tenantId)
      if (tenantId !== undefined) where.tenantId = tenantId
      else where.tenantId = actor.tid
    }
  } else {
    where.tenantId = actor.tid
  }
  return where
}
