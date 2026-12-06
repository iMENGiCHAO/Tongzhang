/**
 * 接口契约静态扫描(A18)
 *
 * 背景:axios 响应拦截器(client.ts)已经把后端的 { code, message, data } 解包成 data。
 * 业务代码如果再写一次二次解包,拿到的是 undefined,
 * 页面就会出现「字段恒为空 / 统计恒为 0 / 表单读不到真值」这类静默错误(A17 就是这么来的)。
 *
 * 这里把规则做成纯函数扫描器,由 scripts/check-contract.ts 在本地/CI 拦截回归,
 * 单元测试见 contract-scan.test.ts。
 */

/** 命中的一条二次解包 */
export interface DoubleUnwrapHit {
  /** 相对路径 */
  file: string
  /** 1 起始行号 */
  line: number
  /** 命中行原文 */
  text: string
}

/** 参数可带类型标注:(r: any) => r.data */
const PARAM = String.raw`\(?\s*([A-Za-z_$][\w$]*)\s*(?::\s*[^)]*)?\s*\)?`

const THEN_DATA_PATTERNS: RegExp[] = [
  new RegExp(String.raw`\.then\(\s*${PARAM}\s*=>\s*\1\s*\.\s*data\b`),
  new RegExp(String.raw`\.then\(\s*${PARAM}\s*=>\s*\{\s*return\s+\1\s*\.\s*data\b`),
  new RegExp(String.raw`\.then\(\s*${PARAM}\s*=>\s*\(\s*\1\s*\.\s*data\s*\)`),
]

const AWAIT_CLIENT_DATA_PATTERN =
  /\bawait\s+client\s*\.\s*(?:get|post|put|delete|patch)\s*\([\s\S]*?\)\s*\.\s*data\b/

/** 去掉注释(保留换行与列位置),避免把说明文字里的示例当成真实代码 */
function stripComments(source: string): string {
  let out = ''
  let i = 0
  let inBlock = false
  while (i < source.length) {
    const c = source[i]
    const n = source[i + 1]
    if (inBlock) {
      if (c === '*' && n === '/') {
        out += '  '
        i += 2
        inBlock = false
        continue
      }
      out += c === '\n' ? '\n' : ' '
      i++
      continue
    }
    if (c === '/' && n === '*') {
      out += '  '
      i += 2
      inBlock = true
      continue
    }
    if (c === '/' && n === '/') {
      let j = i
      while (j < source.length && source[j] !== '\n') {
        out += ' '
        j++
      }
      i = j
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * 扫描单个文件里的二次解包。
 * @param file 相对路径(用于报告)
 * @param source 文件内容
 */
export function scanDoubleUnwrap(file: string, source: string): DoubleUnwrapHit[] {
  const hits: DoubleUnwrapHit[] = []
  const code = stripComments(source)
  const srcLines = source.split(/\r?\n/)
  const patterns = [...THEN_DATA_PATTERNS, AWAIT_CLIENT_DATA_PATTERN]
  for (const re of patterns) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
    let m: RegExpExecArray | null
    while ((m = global.exec(code)) !== null) {
      const before = code.slice(0, m.index)
      const line = before.split(/\r?\n/).length
      const text = srcLines[line - 1] ?? ''
      hits.push({ file, line, text: text.trim() })
      if (m.index === global.lastIndex) global.lastIndex++
    }
  }
  const seen = new Set<string>()
  return hits
    .filter((h) => {
      const key = h.file + ':' + h.line
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.line - b.line)
}
