import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePassword, PASSWORD_MIN_LENGTH } from './password-policy'

test('A31:长度不足 12 位被拒', () => {
  const r = validatePassword('Ab1!2345')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes(String(PASSWORD_MIN_LENGTH))))
})

test('A31:字符类别不足三类被拒', () => {
  assert.equal(validatePassword('abcdefghijklmn').ok, false) // 全小写
  assert.equal(validatePassword('123456781234').ok, false) // 全数字
  assert.equal(validatePassword('Abcdefghijk1').ok, true) // 大小写+数字
})

test('A31:常见弱口令黑名单拦截(即使满足长度与类别)', () => {
  const r = validatePassword('Password123!')
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('常见')))
})

test('A31:M2 leetspeak 与数字后缀变体不能绕过弱口令黑名单', () => {
  const weakPasswords = ['P@ssw0rd!2026', 'Passw0rd!2026', 'Qwerty123456!', 'admin123!']
  for (const password of weakPasswords) {
    const r = validatePassword(password)
    assert.equal(r.ok, false, `${password} 必须被拒绝`)
    assert.ok(r.errors.some((e) => e.includes('常见')), `${password} 必须命中弱口令提示`)
  }
})

test('A31:强密码通过', () => {
  assert.equal(validatePassword('Xk9#mQ2vLp7!').ok, true)
  assert.equal(validatePassword('Tz-Finance#2026').ok, true)
})

test('A31:非字符串输入被拒', () => {
  assert.equal(validatePassword(undefined).ok, false)
  assert.equal(validatePassword(null).ok, false)
  assert.equal(validatePassword(123456 as any).ok, false)
})

test('A31:M2 数字替身 8/6/9 不能绕过弱口令黑名单', () => {
  const weakPasswords = ['8aseball!2026', '6aseball!2026', 'dra9on!2026', 'dra6on!2026', 'p8ssw0rd!2026']
  for (const password of weakPasswords) {
    const r = validatePassword(password)
    assert.equal(r.ok, false, `${password} 必须被拒绝`)
    assert.ok(r.errors.some((e) => e.includes('常见')), `${password} 必须命中弱口令提示`)
  }
})

test('A31:M2 归一化不得误杀强密码', () => {
  for (const password of ['Xk9#mQ2vLp7!', 'Tz-Finance#2026', 'Str0ng#Pass2026', 'N3w#Pass#2026', 'Ledger2026!Books']) {
    assert.equal(validatePassword(password).ok, true, `${password} 必须被放行`)
  }
})
