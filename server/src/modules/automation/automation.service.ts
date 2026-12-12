import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common'
import { PrismaService } from '../../prisma.service'
import { validateRuleDefinition, type RuleDefinition } from './rule-schema'
import { NotificationEmitter } from '../notification/notification-emitter'

const PERIOD_KEY = /^\d{4}-(0[1-9]|1[0-2])$/

/** 期间键必须显式合法:既防客户端换 key 无限重发,也防脏数据进幂等索引。 */
export function assertPeriodKey(periodKey: unknown): string {
  if (typeof periodKey !== 'string' || !PERIOD_KEY.test(periodKey)) {
    throw new BadRequestException('periodKey 必须为 YYYY-MM 形式的自然月')
  }
  return periodKey
}

/** 时区必须是 Intl 认可的 IANA 名,不允许静默降级。 */
function assertTimezone(tz: string): void {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()) } catch {
    throw new BadRequestException(`非法时区:${tz}`)
  }
}

@Injectable()
export class AutomationService {
  constructor(private readonly prisma: PrismaService) {}

  private async getRuleOrThrow(tenantId: number, ruleId: number) {
    const rule = await this.prisma.automationRule.findFirst({ where: { id: ruleId, tenantId } })
    if (!rule) throw new NotFoundException('规则不存在')
    return rule
  }

  async createRule(tenantId: number, input: { code: string; name: string; definition: unknown; priority?: number }) {
    const parsed = validateRuleDefinition(input.definition)
    if (!parsed.ok) throw new BadRequestException(parsed.errors.join(';'))
    assertTimezone(parsed.value.timezone)
    if (!input.code || !input.name) throw new BadRequestException('code 与 name 必填')
    const priority = input.priority ?? 0
    if (!Number.isInteger(priority) || priority < -100 || priority > 100) throw new BadRequestException('priority 必须为 -100 到 100 的整数')
    return this.prisma.automationRule.create({
      data: { tenantId, code: input.code, name: input.name, definition: parsed.value as any, priority },
    })
  }

  async listRules(tenantId: number) {
    return this.prisma.automationRule.findMany({ where: { tenantId }, orderBy: { priority: 'desc' } })
  }

  /** 试运行只统计将影响的单据,不写业务、不发通知、不落运行记录。 */
  async dryRun(tenantId: number, ruleId: number, periodKey: string) {
    const key = assertPeriodKey(periodKey)
    const rule = await this.getRuleOrThrow(tenantId, ruleId)
    const def = rule.definition as RuleDefinition
    if (def.action !== 'approval_timeout_reminder') {
      return { ruleId, periodKey: key, action: def.action, affected: 0, dryRun: true, supported: false }
    }
    const affected = (await this.prisma.voucher.findMany({ where: { tenantId, status: 1 } })).length
    return { ruleId, periodKey: key, action: def.action, affected, dryRun: true, supported: true }
  }

  /**
   * 正式运行:先落 AutomationRun 占位(唯一键),成功后才更新为 success。
   * 并发撞唯一键视为已运行,返回 already_run 而不是 500。
   */
  async run(tenantId: number, ruleId: number, periodKey: string) {
    const key = assertPeriodKey(periodKey)
    const rule = await this.getRuleOrThrow(tenantId, ruleId)
    if (!rule.enabled) throw new BadRequestException('规则已禁用,不能运行')
    const def = rule.definition as RuleDefinition
    if (def.action !== 'approval_timeout_reminder') {
      return { executed: false, reason: 'action_not_implemented' }
    }
    const unique = { tenantId_ruleId_version_periodKey: { tenantId, ruleId, version: rule.version, periodKey: key } }
    if (await this.prisma.automationRun.findUnique({ where: unique })) {
      return { executed: false, reason: 'already_run' }
    }
    let placeholderId: number
    try {
      // 先占位:唯一键保证并发下只有一个请求能拿到执行权。
      const placeholder = await this.prisma.automationRun.create({
        data: { tenantId, ruleId, version: rule.version, periodKey: key, status: 'running', inputSummary: { periodKey: key } },
      })
      placeholderId = placeholder.id
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') return { executed: false, reason: 'already_run' }
      throw error
    }
    try {
      const pending = await this.prisma.voucher.findMany({ where: { tenantId, status: 1 } })
      const users = await this.prisma.user.findMany({
        where: { status: 1, userTenants: { some: { tenantId } } },
        select: { id: true, userRoles: { select: { role: { select: { permissions: true } } } } },
      })
      let dispatched = 0
      for (const v of pending) {
        const recipients = users.filter((u) => u.userRoles.flatMap((ur) => ur.role.permissions).includes('voucher:audit'))
        if (!recipients.length) continue
        NotificationEmitter.emit({
          tenantId, type: 'rule_approval_timeout', title: '审批超时提醒',
          body: `凭证 ${v.no || v.id} 仍处于待审核`, deepLink: '/vouchers',
          entityType: 'voucher', entityId: v.id,
          candidates: recipients.map((u) => ({ userId: u.id, perms: u.userRoles.flatMap((ur) => ur.role.permissions) })),
        })
        dispatched += 1
      }
      const result = { affected: pending.length, dispatched }
      await this.prisma.automationRun.update({ where: { id: placeholderId }, data: { status: 'success', result } })
      return { executed: true, result }
    } catch (error) {
      await this.prisma.automationRun.update({
        where: { id: placeholderId },
        data: { status: 'failed', error: String(error).slice(0, 500), retryCount: { increment: 1 } },
      }).catch(() => {})
      throw error
    }
  }

  async history(tenantId: number, ruleId: number) {
    await this.getRuleOrThrow(tenantId, ruleId)
    return this.prisma.automationRun.findMany({ where: { tenantId, ruleId }, orderBy: { createdAt: 'desc' } })
  }
}
