/**
 * 健康检查探测逻辑(A12)
 *
 * 两个坑:
 *  1) 探测 URL 漏了 /api/v1 前缀 → dev server 返回 index.html,看起来「有响应」;
 *  2) 判定规则写成「非 JSON 且 size>10 即 ok」→ HTML 页面反而被判成功,全部假通过。
 *
 * 这里把 URL 拼装与判定抽成纯函数,页面与测试共用。
 */

/** 后端 API 前缀(与 axios client 的 baseURL 保持一致) */
export const API_PREFIX = '/api/v1'

/** 拼装探测 URL:统一补 /api/v1 前缀 */
export function buildProbeUrl(path: string): string {
  if (!path) return API_PREFIX
  if (/^https?:\/\//i.test(path)) return path
  const p = path.startsWith('/') ? path : `/${path}`
  return p.startsWith(API_PREFIX) ? p : API_PREFIX + p
}

export interface ProbeInput {
  /** HTTP 状态码 */
  httpStatus: number
  /** 响应体文本(非 JSON 时用于识别 HTML) */
  bodyText: string
  /** 响应体字节数 */
  byteLength: number
  /** 期望的最小字节数(导出类探测才填) */
  expectSize?: number
}

export interface ProbeVerdict {
  ok: boolean
  reason: string
}

/**
 * 判定一次探测的结果:
 *  - JSON 接口:HTTP 2xx 且 code===0 才算通过;
 *  - 导出接口:必须是足够大的非 JSON 负载;
 *  - 返回 HTML / 非 JSON:一律失败(说明 URL 前缀错了或被静态资源兜底)。
 */
export function judgeProbe(input: ProbeInput): ProbeVerdict {
  const { httpStatus, bodyText, byteLength, expectSize } = input
  const text = (bodyText ?? '').trim()
  if (httpStatus < 200 || httpStatus >= 300) {
    return { ok: false, reason: `HTTP ${httpStatus}` }
  }
  const looksJson = text.startsWith('{') || text.startsWith('[')
  if (expectSize !== undefined) {
    if (looksJson) {
      return { ok: false, reason: `期望导出文件,却返回 JSON(${text.slice(0, 80)})` }
    }
    if (byteLength < expectSize) {
      return { ok: false, reason: `响应体 ${byteLength} 字节 < 期望 ${expectSize} 字节` }
    }
    return { ok: true, reason: `导出文件 ${byteLength} 字节` }
  }
  if (!looksJson) {
    const kind = /^<!doctype html/i.test(text) || /<html/i.test(text) ? 'HTML 页面' : '非 JSON 响应'
    return { ok: false, reason: `返回 ${kind},不是 API 响应(检查 URL 前缀)` }
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'JSON 解析失败' }
  }
  if (body && typeof body === 'object' && 'code' in (body as Record<string, unknown>)) {
    const record = body as Record<string, unknown>
    if (record.code !== 0) {
      return { ok: false, reason: String(record.message || `业务错误 code=${record.code}`) }
    }
  }
  return { ok: true, reason: '正常' }
}
