import { Body, Controller, Get, Post } from '@nestjs/common'
import { CurrentTid, Perm } from '../../common/decorators'
import { AiService } from './ai.service'

@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** 前端据此隐藏/显示 AI 入口;未配置时不报错,只返回 disabled。 */
  @Get('status')
  @Perm('ai:query')
  status() { return this.ai.status() }

  @Post('ask')
  @Perm('ai:query')
  ask(@CurrentTid() tenantId: number, @Body() dto: { question?: string }) {
    return this.ai.ask(tenantId, String(dto?.question ?? ''))
  }
}
