import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateAudit, loadExceptions, parseAuditJson } from './audit-gate'

/**
 * A32 依赖漏洞门禁回归测试:
 * CI 用 pnpm audit --prod --audit-level high 阻断发布,
 * 例外机制必须带到期日,过期例外自动失效(重新阻断)。
 */

const NOW = new Date('2026-12-06T00:00:00.000Z')

function auditJson(entries: Record<string, any>) {
  return JSON.stringify({
    advisories: {
      '1001': {
        module_name: 'cross-spawn',
        severity: 'critical',
        title: 'Command injection',
        url: 'https://github.com/advisories/GHSA-test',
        findings: [{ version: '7.0.6', paths: ['.>@modelcontextprotocol/sdk>cross-spawn'] }],
        patched_versions: '>=7.1.1',
      },
      '1002': {
        module_name: 'multer',
        severity: 'high',
        title: 'DoS via pending fileFilter',
        url: 'https://github.com/advisories/GHSA-test2',
        findings: [{ version: '2.0.2', paths: ['.>@nestjs/platform-express>multer'] }],
        patched_versions: '>=2.5.0',
      },
      '1003': {
        module_name: 'body-parser',
        severity: 'moderate',
        title: 'moderate issue',
        url: 'https://github.com/advisories/GHSA-test3',
        findings: [{ version: '1.20.4', paths: ['.>body-parser'] }],
        patched_versions: '>=1.20.9',
      },
    },
    metadata: { vulnerabilities: { info: 0, low: 1, moderate: 1, high: 1, critical: 1, total: 3 } },
  })
}

test('audit 门禁:high/critical 未豁免时判定为不通过', () => {
  const result = evaluateAudit(parseAuditJson(auditJson({})), [], NOW)
  assert.equal(result.passed, false, '存在未豁免的 critical/high 必须阻断')
  assert.equal(result.blocked.length, 2, 'critical + high 两条都应阻断')
  assert.ok(result.blocked.some((b: any) => b.module === 'cross-spawn'))
  assert.ok(result.blocked.some((b: any) => b.module === 'multer'))
})

test('audit 门禁:moderate 不阻断门禁(只统计不拦截)', () => {
  const result = evaluateAudit(parseAuditJson(auditJson({})), [], NOW)
  assert.equal(result.blocked.some((b: any) => b.module === 'body-parser'), false)
  assert.equal(result.ignored.length, 1)
  assert.equal(result.ignored[0].module, 'body-parser')
})

test('audit 门禁:未到期例外可放行对应漏洞', () => {
  const exceptions = [
    {
      id: 'GHSA-test',
      module: 'cross-spawn',
      reason: '仅 Windows 受影响,生产为 Linux 容器',
      expiresAt: '2027-01-01',
    },
  ]
  const result = evaluateAudit(parseAuditJson(auditJson({})), exceptions, NOW)
  assert.equal(result.blocked.some((b: any) => b.module === 'cross-spawn'), false, '未到期例外应放行')
  assert.equal(result.blocked.length, 1, 'multer 未豁免仍应阻断')
  assert.equal(result.passed, false)
})

test('audit 门禁:过期例外不再放行,漏洞重新阻断', () => {
  const exceptions = [
    {
      id: 'GHSA-test',
      module: 'cross-spawn',
      reason: '已过期',
      expiresAt: '2026-01-01',
    },
  ]
  const result = evaluateAudit(parseAuditJson(auditJson({})), exceptions, NOW)
  assert.equal(result.blocked.some((b: any) => b.module === 'cross-spawn'), true, '过期例外必须失效')
  assert.equal(result.expiredExceptions.length, 1)
  assert.equal(result.expiredExceptions[0].id, 'GHSA-test')
  assert.equal(result.passed, false)
})

test('audit 门禁:例外必须带到期日,缺失即视为无效例外(不放行)', () => {
  const exceptions = [{ id: 'GHSA-test', module: 'cross-spawn', reason: '忘了写到期日' }]
  const result = evaluateAudit(parseAuditJson(auditJson({})), exceptions, NOW)
  assert.equal(result.blocked.some((b: any) => b.module === 'cross-spawn'), true)
  assert.equal(result.invalidExceptions.length, 1)
})

test('audit 门禁:全部漏洞清零时通过', () => {
  const empty = JSON.stringify({ advisories: {}, metadata: { vulnerabilities: { total: 0 } } })
  const result = evaluateAudit(parseAuditJson(empty), [], NOW)
  assert.equal(result.passed, true)
  assert.equal(result.blocked.length, 0)
})

test('audit 例外清单加载:缺文件返回空数组,不抛异常', () => {
  const exceptions = loadExceptions('/tmp/does-not-exist-audit-exceptions.json')
  assert.deepEqual(exceptions, [])
})

test('audit 例外清单加载:解析 JSON 数组', () => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tz-audit-ex-'))
  const file = path.join(dir, 'exceptions.json')
  fs.writeFileSync(file, JSON.stringify([{ id: 'GHSA-x', module: 'foo', reason: 'r', expiresAt: '2027-01-01' }]))
  try {
    const exceptions = loadExceptions(file)
    assert.equal(exceptions.length, 1)
    assert.equal(exceptions[0].id, 'GHSA-x')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
