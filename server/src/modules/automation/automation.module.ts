import { Module } from '@nestjs/common'
import { AutomationController } from './automation.controller'
import { AutomationService } from './automation.service'
import { NotificationModule } from '../notification/notification.module'

@Module({ imports: [NotificationModule], controllers: [AutomationController], providers: [AutomationService] })
export class AutomationModule {}
