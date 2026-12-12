import { Body, Controller, Get, Param, ParseIntPipe, Post } from '@nestjs/common'
import { CurrentTid, Perm } from '../../common/decorators'
import { AutomationService } from './automation.service'

@Controller('automation/rules')
export class AutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Post()
  @Perm('automation:manage')
  create(@CurrentTid() tenantId: number, @Body() dto: { code: string; name: string; definition: unknown; priority?: number }) {
    return this.automation.createRule(tenantId, dto)
  }

  @Get()
  @Perm('automation:manage')
  list(@CurrentTid() tenantId: number) { return this.automation.listRules(tenantId) }

  @Post(':id/dry-run')
  @Perm('automation:manage')
  dryRun(@CurrentTid() tenantId: number, @Param('id', ParseIntPipe) id: number, @Body() dto: { periodKey?: string }) {
    return this.automation.dryRun(tenantId, id, String(dto?.periodKey ?? ''))
  }

  @Post(':id/run')
  @Perm('automation:manage')
  run(@CurrentTid() tenantId: number, @Param('id', ParseIntPipe) id: number, @Body() dto: { periodKey?: string }) {
    return this.automation.run(tenantId, id, String(dto?.periodKey ?? ''))
  }

  @Get(':id/runs')
  @Perm('automation:manage')
  history(@CurrentTid() tenantId: number, @Param('id', ParseIntPipe) id: number) {
    return this.automation.history(tenantId, id)
  }
}
