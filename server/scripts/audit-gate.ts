#!/usr/bin/env -S pnpm exec tsx
/**
 * A32 依赖漏洞门禁 CLI:
 * 用法:pnpm exec tsx scripts/audit-gate.ts [--exceptions <file>] [--json <audit.json>] [--project <dir>]
 * - 默认执行 `pnpm audit --prod --json` 并读取其输出
 * - high/critical 未被有效例外豁免 → 退出码 1(阻断 CI)
 * - 例外必须带 expiresAt;过期/缺到期日的例外不生效并打印告警
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { evaluateAudit, loadExceptions, parseAuditJson } from '../src/common/audit-gate'

const serverRoot = resolve(__dirname, '..')
const repoRoot = resolve(serverRoot, '..')

function parseArgs(argv: string[]) {
  const args = { exceptions: resolve(repoRoot, 'security/audit-exceptions.json'), json: '', project: serverRoot }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--exceptions' && argv[i + 1]) {
      args.exceptions = resolve(process.cwd(), argv[i + 1])
      i += 1
    } else if (argv[i] === '--json' && argv[i + 1]) {
      args.json = resolve(process.cwd(), argv[i + 1])
      i += 1
    } else if (argv[i] === '--project' && argv[i + 1]) {
      // 指定被审计的 pnpm workspace 根(server / web)
      args.project = resolve(process.cwd(), argv[i + 1])
      i += 1
    }
  }
  return args
}

function runAudit(projectDir: string): string {
  try {
    // pnpm audit 命中漏洞时退出码非 0,这里只需要它的 JSON 输出
    return execFileSync('pnpm', ['audit', '--prod', '--json'], {
      cwd: projectDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e: any) {
    // 退出码非 0 时 stdout 仍含完整 JSON
    if (e?.stdout) return String(e.stdout)
    throw e
  }
}

const args = parseArgs(process.argv.slice(2))

let raw = ''
if (args.json) {
  if (!existsSync(args.json)) {
    console.error(`[audit-gate] 指定的 audit JSON 不存在: ${args.json}`)
    process.exit(2)
  }
  raw = readFileSync(args.json, 'utf8')
} else {
  raw = runAudit(args.project)
}

const parsed = parseAuditJson(raw)
const exceptions = loadExceptions(args.exceptions)
const result = evaluateAudit(parsed, exceptions, new Date())

for (const ex of result.expiredExceptions) {
  console.warn(`[audit-gate] 例外已过期,不再放行: ${ex.id} (${ex.module}) expiresAt=${ex.expiresAt}`)
}
for (const ex of result.invalidExceptions) {
  console.warn(`[audit-gate] 例外缺少 reason/expiresAt,视为无效: ${ex.id || ex.module}`)
}

if (result.blocked.length === 0) {
  console.log(`[audit-gate] 通过:未发现未豁免的 high/critical 依赖漏洞(忽略 ${result.ignored.length} 条)`)
  process.exit(0)
}

console.error(`[audit-gate] 阻断:发现 ${result.blocked.length} 条未豁免的 high/critical 依赖漏洞:`)
for (const adv of result.blocked) {
  console.error(`  - [${adv.severity}] ${adv.module}: ${adv.title} (修复版本: ${adv.patchedVersions || '未知'}) ${adv.url}`)
}
console.error('[audit-gate] 如确需豁免,请在 security/audit-exceptions.json 添加带 expiresAt 的条目')
process.exit(1)