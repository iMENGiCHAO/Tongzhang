import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * A32 audit 门禁 CLI 端到端测试:
 * 用 --json 传入离线 audit 报告,验证脚本的退出码语义:
 *  - 有未豁免 high/critical → 退出码 1(阻断)
 *  - 有有效例外 → 退出码 0
 *  - 例外过期 → 退出码 1
 */

// 本文件位于 server/src/common/,仓库根 = server/src/common → 上两级是 server
const serverRoot = resolve(__dirname, '../..')
const script = resolve(serverRoot, 'scripts/audit-gate.ts')

function makeReport(severity: string, moduleName: string, id: string) {
  return JSON.stringify({
    advisories: {
      '1': {
        module_name: moduleName,
        severity,
        title: 'test advisory',
        url: `https://github.com/advisories/${id}`,
        findings: [{ version: '1.0.0', paths: ['.>' + moduleName] }],
        patched_versions: '>=9.9.9',
      },
    },
    metadata: { vulnerabilities: { total: 1 } },
  })
}

function runGate(jsonPath: string, exceptionsPath?: string) {
  const args = ['exec', 'tsx', script, '--json', jsonPath]
  if (exceptionsPath) args.push('--exceptions', exceptionsPath)
  try {
    const stdout = execFileSync('pnpm', args, { cwd: serverRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, stdout, stderr: '' }
  } catch (e: any) {
    return { code: e?.status ?? 1, stdout: String(e?.stdout ?? ''), stderr: String(e?.stderr ?? '') }
  }
}

test('audit 门禁 CLI:存在未豁免 high 漏洞时退出码为 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-gate-cli-'))
  const json = join(dir, 'audit.json')
  writeFileSync(json, makeReport('high', 'left-pad', 'GHSA-cli-test'))
  try {
    const r = runGate(json)
    assert.equal(r.code, 1, '未豁免 high 漏洞必须以非零退出码阻断')
    assert.match(r.stderr, /阻断/, '应输出阻断信息')
    assert.match(r.stderr, /left-pad/, '应列出漏洞包名')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('audit 门禁 CLI:critical 漏洞被有效例外豁免时退出码为 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-gate-cli-'))
  const json = join(dir, 'audit.json')
  const ex = join(dir, 'exceptions.json')
  writeFileSync(json, makeReport('critical', 'left-pad', 'GHSA-cli-test'))
  writeFileSync(ex, JSON.stringify([{ id: 'GHSA-cli-test', module: 'left-pad', reason: '测试豁免', expiresAt: '2099-01-01' }]))
  try {
    const r = runGate(json, ex)
    assert.equal(r.code, 0, '有效例外应放行')
    assert.match(r.stdout, /通过/, '应输出通过信息')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('audit 门禁 CLI:例外过期后退出码恢复为 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-gate-cli-'))
  const json = join(dir, 'audit.json')
  const ex = join(dir, 'exceptions.json')
  writeFileSync(json, makeReport('critical', 'left-pad', 'GHSA-cli-test'))
  writeFileSync(ex, JSON.stringify([{ id: 'GHSA-cli-test', module: 'left-pad', reason: '已过期', expiresAt: '2020-01-01' }]))
  try {
    const r = runGate(json, ex)
    assert.equal(r.code, 1, '过期例外不得放行')
    assert.match(r.stderr, /例外已过期/, '应提示例外过期')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('audit 门禁 CLI:moderate 漏洞不阻断(退出码 0)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-gate-cli-'))
  const json = join(dir, 'audit.json')
  writeFileSync(json, makeReport('moderate', 'left-pad', 'GHSA-cli-test'))
  try {
    const r = runGate(json)
    assert.equal(r.code, 0, 'moderate 不应阻断门禁')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
