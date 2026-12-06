import test from 'node:test'
import assert from 'node:assert/strict'
import { LoginThrottle, LOGIN_FAILED_MESSAGE, LOGIN_LOCK_MESSAGE } from './login-throttle'

test('A29:同一 IP 换用户名失败会计入 IP 总量并触发 IP 锁', () => {
  LoginThrottle.reset()
  const ip = '10.0.0.9'
  for (let i = 0; i < LoginThrottle.IP_FAIL_LIMIT; i++) {
    LoginThrottle.recordFailure(ip, 'user_' + i)
  }
  const lockedSec = LoginThrottle.checkLocked(ip, 'fresh_user')
  assert.ok(lockedSec !== null, '换用户名也应命中 IP 锁')
})

test('A29:用户级 5 次失败锁 30 分钟,文案不含剩余次数', () => {
  LoginThrottle.reset()
  for (let i = 0; i < 5; i++) LoginThrottle.recordFailure('1.1.1.1', 'alice')
  const sec = LoginThrottle.checkLocked('1.1.1.1', 'alice')
  assert.ok(sec !== null && sec > 0)
  assert.ok(!LOGIN_FAILED_MESSAGE.includes('尝试机会'), '失败文案不得泄露剩余尝试次数')
  assert.ok(!LOGIN_FAILED_MESSAGE.includes('用户不存在'))
})

test('A29:登录成功清零该组合的计数', () => {
  LoginThrottle.reset()
  LoginThrottle.recordFailure('2.2.2.2', 'bob')
  LoginThrottle.recordFailure('2.2.2.2', 'bob')
  LoginThrottle.clear('2.2.2.2', 'bob')
  assert.equal(LoginThrottle.checkLocked('2.2.2.2', 'bob'), null)
})

test('A29:锁定到期后自动解除', () => {
  LoginThrottle.reset()
  LoginThrottle.recordFailure('3.3.3.3', 'carol', Date.now() - 61_000)
  LoginThrottle.recordFailure('3.3.3.3', 'carol', Date.now() - 61_000)
  LoginThrottle.recordFailure('3.3.3.3', 'carol', Date.now() - 61_000)
  assert.equal(LoginThrottle.checkLocked('3.3.3.3', 'carol', Date.now()), null)
})
