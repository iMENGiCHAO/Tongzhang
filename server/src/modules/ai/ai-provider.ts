export interface AiProviderStatus {
  enabled: boolean
  name?: string
  reason?: string
}

/**
 * 解析 AI Provider 状态。未配置或配置残缺一律禁用并给出可读原因;
 * 返回值只含名称与原因,绝不含密钥原文。
 */
export function resolveAiProvider(env: NodeJS.ProcessEnv = process.env): AiProviderStatus {
  const enabledFlag = String(env.AI_ENABLED ?? '').trim().toLowerCase()
  if (['false', '0', 'off', 'no'].includes(enabledFlag)) {
    return { enabled: false, reason: 'AI 功能已被 AI_ENABLED=false 显式关闭' }
  }
  const provider = (env.AI_PROVIDER ?? '').trim()
  const key = (env.AI_API_KEY ?? '').trim()
  const baseUrl = (env.AI_BASE_URL ?? '').trim()
  const model = (env.AI_MODEL ?? '').trim()
  if (!provider) return { enabled: false, reason: '未配置 AI Provider(AI_PROVIDER)' }
  const missing: string[] = []
  if (!key) missing.push('AI_API_KEY')
  if (!baseUrl) missing.push('AI_BASE_URL')
  if (!model) missing.push('AI_MODEL')
  if (missing.length) return { enabled: false, reason: `AI Provider 缺少配置:${missing.join(',')}` }
  return { enabled: true, name: provider }
}
