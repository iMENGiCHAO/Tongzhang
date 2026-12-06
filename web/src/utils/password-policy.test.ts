import test from 'node:test'
import assert from 'node:assert/strict'

test('A31:M3 前端密码策略与服务端一致', async () => {
  const policy: any = await import('./password-policy').catch(() => null)
  assert.ok(policy, '必须提供统一的密码策略模块')
  assert.equal(typeof policy.validatePassword, 'function')
  assert.equal(policy.PASSWORD_MIN_LENGTH, 12)

  const strong = policy.validatePassword('Xk9#mQ2vLp7!')
  assert.equal(strong.ok, true)

  const short = policy.validatePassword('Ab1!2345')
  assert.equal(short.ok, false)
  assert.ok(short.errors.includes('密码长度至少 12 位'))

  const fewClasses = policy.validatePassword('abcdefghijklmn')
  assert.equal(fewClasses.ok, false)
  assert.ok(fewClasses.errors.includes('密码需包含大写字母、小写字母、数字、符号中的至少三类'))

  const weak = policy.validatePassword('P@ssw0rd!2026')
  assert.equal(weak.ok, false)
  assert.ok(weak.errors.includes('密码过于常见,请更换为不易猜测的口令'))

  for (const password of ['Passw0rd!2026', 'Qwerty123456!', 'admin123!']) {
    assert.equal(policy.validatePassword(password).ok, false, `${password} 必须被拒绝`)
  }
})

test('A31:M3 前端策略与服务端同步拦截 8/6/9 数字替身', async () => {
  const policy: any = await import('./password-policy').catch(() => null)
  for (const password of ['8aseball!2026', '6aseball!2026', 'dra9on!2026', 'dra6on!2026', 'p8ssw0rd!2026']) {
    assert.equal(policy.validatePassword(password).ok, false, `${password} 必须被拒绝`)
  }
  for (const password of ['Xk9#mQ2vLp7!', 'Tz-Finance#2026', 'Ledger2026!Books']) {
    assert.equal(policy.validatePassword(password).ok, true, `${password} 必须被放行`)
  }
})
