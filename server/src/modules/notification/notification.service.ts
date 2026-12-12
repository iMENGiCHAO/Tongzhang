import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common'
import { PrismaService } from '../../prisma.service'
import { BadRequestException } from '@nestjs/common'
import { filterRecipients, isDeepLinkAllowed } from './notification-rules'
import { NotificationEmitter } from './notification-emitter'

@Injectable()
export class NotificationService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit(): void { NotificationEmitter.init(this) }

  /** 列表只返回当前用户在本账套的通知。unreadOnly 只控制过滤,不改变权限边界。 */
  async list(tenantId: number, userId: number, unreadOnly: boolean) {
    return this.prisma.notification.findMany({
      where: { tenantId, userId, ...(unreadOnly ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    })
  }

  async unreadCount(tenantId: number, userId: number) {
    const count = await this.prisma.notification.count({ where: { tenantId, userId, readAt: null } })
    return { count }
  }

  /** 只允许接收人标记自己的通知;已读幂等;跨账套/他人一律 404。 */
  async markRead(tenantId: number, userId: number, notificationId: number) {
    const found = await this.prisma.notification.findFirst({
      where: { id: notificationId, tenantId, userId },
    })
    if (!found) throw new NotFoundException('通知不存在')
    if (found.readAt) return found
    // 条件更新:where 同时带租户/用户/readAt=null,重复并发标记只有一个能命中,避免竞态重复写库。
    const updated = await this.prisma.notification.updateMany({
      where: { id: notificationId, tenantId, userId, readAt: null },
      data: { readAt: new Date() },
    })
    if (updated.count === 0) return this.prisma.notification.findFirst({ where: { id: notificationId, tenantId, userId } })
    return this.prisma.notification.findFirst({ where: { id: notificationId, tenantId, userId } })
  }

  /** 派发通知:深链必须在白名单、收件人必须按实体权限过滤;全部通过后才写库。 */
  async dispatch(input: {
    tenantId: number
    type: string
    title: string
    body: string
    deepLink: string
    entityType: string
    entityId?: number | null
    dueAt?: Date | null
    candidates: { userId: number; perms: string[] }[]
  }) {
    if (!isDeepLinkAllowed(input.deepLink)) throw new BadRequestException('通知深链非法')
    const recipients = filterRecipients(input.candidates, input.entityType)
    if (!recipients.length) return { created: 0 }
    const data = recipients.map((r) => ({
      tenantId: input.tenantId,
      userId: r.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      deepLink: input.deepLink,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      dueAt: input.dueAt ?? null,
    }))
    await this.prisma.notification.createMany({ data })
    return { created: data.length }
  }
}
