import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import { PrismaService } from '../../prisma.service'
import { resolveAiProvider, type AiProviderStatus } from './ai-provider'
import { validateAnswer } from './ai-answer'

export interface AiProviderLike extends AiProviderStatus {
  ask?: (question: string, ctx: { tenantId: number }) => Promise<unknown>
}

@Injectable()
export class AiService {
  /**
   * Provider 在构造时从环境解析,不通过构造参数注入:
   * 可选构造参数会让 Nest DI 尝试解析 Object 而启动失败。
   */
  constructor(private readonly prisma: PrismaService) {}

  private get provider(): AiProviderLike {
    return (this as unknown as { _provider?: AiProviderLike })._provider ?? resolveAiProvider()
  }

  /** 测试/扩展入口:替换 Provider 实现。 */
  setProvider(provider: AiProviderLike): void {
    (this as unknown as { _provider?: AiProviderLike })._provider = provider
  }

  status() {
    return { enabled: this.provider.enabled, name: this.provider.name, reason: this.provider.reason }
  }

  /**
   * 只读问答:未配置直接 503;模型输出必须通过回答契约(期间+引用+非空),
   * 否则明确拒答。全程不产生任何凭证写入。
   */
  async ask(tenantId: number, question: string) {
    if (!this.provider.enabled) {
      throw new ServiceUnavailableException(this.provider.reason || 'AI 功能未启用')
    }
    if (typeof question !== 'string' || !question.trim()) {
      return { ok: false, reason: 'empty_question' }
    }
    if (question.length > 1000) {
      return { ok: false, reason: 'question_too_long' }
    }
    // 配置了 Provider 但尚无真实 ask 实现时,必须显式不可用,不能"状态可用、问答恒拒"。
    if (typeof this.provider.ask !== 'function') {
      throw new ServiceUnavailableException('AI Provider 已配置但未接入问答实现')
    }
    const raw = this.provider.ask ? await this.provider.ask(question.trim(), { tenantId }) : null
    const verdict = validateAnswer(raw as any)
    if (!verdict.ok) return { ok: false, reason: verdict.reason }
    return { ok: true, answer: verdict.answer, periodKey: verdict.periodKey, citations: verdict.citations }
  }
}
