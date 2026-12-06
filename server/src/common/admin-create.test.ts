import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAdminArgs, passwordCheck, adminCreateUsage } from './admin-create'

/**
 * 生产建号脚本参数解析与校验单测(A23):
 * 生产环境 seed 跳过演示账号后,必须能用 scripts/admin-create.ts 建首个管理员。
 */

test('解析完整参数:用户名/密码/姓名/账套/重置标记', () => {
  const a = parseAdminArgs(['--username', 'opsadmin', '--password', 'Str0ng#Pass2026', '--real-name', '张三', '--tenant', '2', '--reset-password'])
  assert.equal(a.username, 'opsadmin')
  assert.equal(a.password, 'Str0ng#Pass2026')
  assert.equal(a.realName, '张三')
  assert.equal(a.tenantId, 2)
  assert.equal(a.resetPassword, true)
})

test('默认值:无账套、不重置密码', () => {
  const a = parseAdminArgs(['--username', 'admin', '--password', 'Str0ng#Pass2026', '--real-name', '管理员'])
  assert.equal(a.tenantId, undefined)
  assert.equal(a.resetPassword, false)
})

test('缺用户名 → 报错且提示用法', () => {
  assert.throws(() => parseAdminArgs(['--password', 'Str0ng#Pass2026', '--real-name', 'x']), (e: any) => /--username/.test(e.message))
})

test('缺密码 → 报错', () => {
  assert.throws(() => parseAdminArgs(['--username', 'admin', '--real-name', 'x']), /--password/)
})

test('缺姓名 → 报错', () => {
  assert.throws(() => parseAdminArgs(['--username', 'admin', '--password', 'Str0ng#Pass2026']), /--real-name/)
})

test('A31:密码不满足策略(过短) → 报错', () => {
  assert.throws(() => parseAdminArgs(['--username', 'admin', '--password', 'abc12', '--real-name', 'x']), /安全要求|12/)
})

test('用户名含非法字符 → 报错', () => {
  assert.throws(() => parseAdminArgs(['--username', 'bad name!', '--password', 'Str0ng#Pass2026', '--real-name', 'x']), /用户名/)
})

test('账套参数必须为正整数', () => {
  assert.throws(() => parseAdminArgs(['--username', 'a1', '--password', 'Str0ng#Pass2026', '--real-name', 'x', '--tenant', 'abc']), /--tenant/)
  assert.throws(() => parseAdminArgs(['--username', 'a1', '--password', 'Str0ng#Pass2026', '--real-name', 'x', '--tenant', '0']), /--tenant/)
})

test('未知参数 → 报错', () => {
  assert.throws(() => parseAdminArgs(['--username', 'a1', '--password', 'Str0ng#Pass2026', '--real-name', 'x', '--bogus']), /未知参数/)
})

test('A31:强密码通过策略;弱密码被拒并给出原因', () => {
  const strong = passwordCheck(parseAdminArgs(['--username', 'a1', '--password', 'Str0ng#Pass2026', '--real-name', 'x']))
  assert.equal(strong.ok, true)
  assert.deepEqual(strong.errors, [])
  const weak = passwordCheck({ username: 'a1', password: 'abc123', realName: 'x', resetPassword: false })
  assert.equal(weak.ok, false)
  assert.ok(weak.errors.length > 0, '弱密码应有不通过原因')
})

test('用法说明包含全部参数与示例', () => {
  const u = adminCreateUsage()
  for (const k of ['--username', '--password', '--real-name', '--tenant', '--reset-password', 'scripts/admin-create.ts']) {
    assert.ok(u.includes(k), `用法应包含 ${k}`)
  }
})
