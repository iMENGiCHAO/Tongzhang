import type { NotificationService } from './notification.service'

/**
 * 通知发射器(模块级单例,沿用项目 UserStateCache/TokenBlacklist 模式)。
 * 业务服务在提交成功后 fire-and-forget 派发:通知失败绝不阻塞凭证/报销主流程。
 */
export class NotificationEmitter {
  private static service: NotificationService | null = null

  static init(service: NotificationService | null): void { this.service = service }

  static emit(input: Parameters<NotificationService['dispatch']>[0]): void {
    if (!this.service) return
    void this.service.dispatch(input).catch(() => { /* 通知失败不影响业务主流程 */ })
  }
}
