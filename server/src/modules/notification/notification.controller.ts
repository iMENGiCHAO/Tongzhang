import { Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common'
import { CurrentTid, CurrentUser, Perm } from '../../common/decorators'
import { NotificationService } from './notification.service'

@Controller('notifications')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @Perm('notification:view')
  list(@CurrentTid() tenantId: number, @CurrentUser() user: { uid: number }, @Query('unreadOnly') unreadOnly?: string) {
    return this.notifications.list(tenantId, user.uid, unreadOnly === 'true')
  }

  @Get('unread-count')
  @Perm('notification:view')
  unreadCount(@CurrentTid() tenantId: number, @CurrentUser() user: { uid: number }) {
    return this.notifications.unreadCount(tenantId, user.uid)
  }

  @Post(':id/read')
  @Perm('notification:view')
  markRead(
    @CurrentTid() tenantId: number,
    @CurrentUser() user: { uid: number },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.notifications.markRead(tenantId, user.uid, id)
  }
}
