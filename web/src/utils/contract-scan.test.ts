import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanDoubleUnwrap, type DoubleUnwrapHit } from './contract-scan'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SRC_ROOT = join(HERE, '..')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|vue)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full)
  }
  return out
}

test('A18 扫描器:检出 .then(r => r.data) 形式的二次解包', () => {
  const src = ['export const f = () => client.get("/x").then((r: any) => r.data)'].join('\n')
  const hits = scanDoubleUnwrap('demo.ts', src)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].line, 1)
  assert.match(hits[0].text, /r\.data/)
})

test('A18 扫描器:检出 await client.get(...).data 形式的二次解包', () => {
  const src = ['const x = await client.get("/x").data'].join('\n')
  assert.equal(scanDoubleUnwrap('demo.ts', src).length, 1)
})

test('A18 扫描器:正常的一次解包写法不误报', () => {
  const ok = [
    "export const f = () => client.get('/x').then(Adapters.list)",
    "export const g = () => client.get('/x').then((d) => ({ ...d, extra: 1 }))",
    "export const h = () => client.get('/x').then((d) => d.list)",
  ].join('\n')
  assert.deepEqual(scanDoubleUnwrap('demo.ts', ok), [])
})

test('A18 扫描器:仓库源码零二次解包(回归防线)', () => {
  const files = walk(SRC_ROOT)
  const hits: DoubleUnwrapHit[] = []
  for (const f of files) hits.push(...scanDoubleUnwrap(relative(SRC_ROOT, f), readFileSync(f, 'utf8')))
  assert.deepEqual(
    hits.map((h) => `${h.file}:${h.line} ${h.text}`),
    [],
    'client 响应拦截器已解包一次,业务代码不得再取 .data',
  )
})
