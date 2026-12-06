/**
 * RefreshSession 清理(A30 配套):
 * refresh 每次轮换都会新增一行会话记录,若不清理表会无限增长。
 * 清理已自然过期(expAt < now)的会话即可,吊销记录保留到过期以支撑复用检测。
 */

export async function pruneRefreshSessions(prisma: any, now: Date = new Date()): Promise<number> {
  try {
    const res = await prisma.refreshSession.deleteMany({ where: { expAt: { lt: now } } })
    return Number(res?.count ?? 0)
  } catch {
    // 清理失败不影响主流程
    return 0
  }
}
