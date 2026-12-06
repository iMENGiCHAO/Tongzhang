/**
 * 接口契约扫描脚本(A18):
 *
 * 用法: pnpm contract:scan
 * 作用: 扫描 src/ 下所有 .ts/.vue,检出「client 已解包一次、业务代码再取 .data」的二次解包,
 *       命中即以非 0 退出,防止 A17 类静默错误回归。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanDoubleUnwrap, type DoubleUnwrapHit } from '../src/utils/contract-scan'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SRC_ROOT = join(HERE, '..', 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|vue)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full)
  }
  return out
}

const hits: DoubleUnwrapHit[] = []
for (const file of walk(SRC_ROOT)) {
  hits.push(...scanDoubleUnwrap(relative(SRC_ROOT, file), readFileSync(file, 'utf8')))
}

if (hits.length) {
  console.error('✗ 检测到二次解包(client 拦截器已解包一次,业务代码不得再取 .data):')
  for (const h of hits) console.error(`  ${h.file}:${h.line}  ${h.text}`)
  process.exit(1)
}

console.log('✓ 接口契约扫描通过:无二次解包')
