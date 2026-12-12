import test from 'node:test'
import assert from 'node:assert/strict'
import { ServiceUnavailableException } from '@nestjs/common'
import { AiService } from './ai.service'

function harness(providerEnabled: boolean, modelOutput: any) {
  const writes: string[] = []
  const prisma: any = {
    voucher: { create: async () => { writes.push('voucher.create'); return {} }, createMany: async () => { writes.push('voucher.createMany'); return { count: 0 } } },
  }
  const provider = providerEnabled ? { enabled: true, name: 'stub', ask: async () => modelOutput } : { enabled: false, reason: '未配置 AI Provider(AI_PROVIDER)' }
  const service = new AiService(prisma)
  service.setProvider(provider as any)
  return { service, writes }
}

test('未配置 Provider 时 ask 返回 503 并给出原因', async () => {
  const { service } = harness(false, null)
  await assert.rejects(() => service.ask(1, '本月收入多少'), ServiceUnavailableException)
})

test('合法模型输出经契约校验后返回引用', async () => {
  const { service } = harness(true, {
    answer: '2026-02 营业收入 150,000.00 元。',
    periodKey: '2026-02',
    citations: [{ label: '利润表', deepLink: '/reports/income' }],
  })
  const out: any = await service.ask(1, '本月收入多少')
  assert.equal(out.ok, true)
  assert.equal(out.periodKey, '2026-02')
  assert.equal(out.citations.length, 1)
})

test('模型编造(无引用)时拒答而不是返回数字', async () => {
  const { service } = harness(true, { answer: '本月收入 999,999 元', periodKey: '2026-02', citations: [] })
  const out: any = await service.ask(1, '本月收入多少')
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'missing_citation')
})

test('AI 问答绝不产生凭证写入', async () => {
  const { service, writes } = harness(true, {
    answer: '建议增加一笔分录。',
    periodKey: '2026-02',
    citations: [{ label: '凭证列表', deepLink: '/vouchers' }],
  })
  await service.ask(1, '帮我记一笔账')
  assert.deepEqual(writes, [])
})

test('配置齐全但无问答实现时必须 503,不得状态可用而问答恒拒', async () => {
  const prisma: any = {}
  const service = new AiService(prisma)
  service.setProvider({ enabled: true, name: 'configured-only' } as any)
  await assert.rejects(() => service.ask(1, '本月收入多少'), ServiceUnavailableException)
})

test('超长问题被拒绝', async () => {
  const { service } = harness(true, { answer: 'x', periodKey: '2026-02', citations: [{ label: 'x', deepLink: '/vouchers' }] })
  const out: any = await service.ask(1, 'a'.repeat(1001))
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'question_too_long')
})

test('status 未配置时 disabled 且不含密钥', async () => {
  const { service } = harness(false, null)
  const status: any = service.status()
  assert.equal(status.enabled, false)
  assert.equal(JSON.stringify(status).includes('sk-'), false)
})
