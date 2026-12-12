import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAiProvider } from './ai-provider'

test('未配置 Provider 时禁用且给出明确原因', () => {
  const out = resolveAiProvider({})
  assert.equal(out.enabled, false)
  assert.match(out.reason, /未配置/)
})

test('配置完整时启用并给出 Provider 名称', () => {
  const out = resolveAiProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-test-0123456789', AI_BASE_URL: 'https://api.example.com/v1', AI_MODEL: 'demo-model' })
  assert.equal(out.enabled, true)
  assert.equal(out.name, 'openai-compatible')
})

test('配置残缺时禁用,不半开', () => {
  const out = resolveAiProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-test' })
  assert.equal(out.enabled, false)
  assert.match(out.reason, /缺少/)
})

test('状态结果绝不包含密钥原文', () => {
  const secret = 'sk-super-secret-value-123456'
  const out = resolveAiProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: secret, AI_BASE_URL: 'https://api.example.com/v1', AI_MODEL: 'm' })
  assert.equal(JSON.stringify(out).includes(secret), false)
})

test('显式关闭开关优先于其他配置', () => {
  const out = resolveAiProvider({ AI_ENABLED: 'false', AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_BASE_URL: 'https://x/v1', AI_MODEL: 'm' })
  assert.equal(out.enabled, false)
  assert.match(out.reason, /关闭/)
})
