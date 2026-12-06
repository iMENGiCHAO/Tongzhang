import test from 'node:test'
import assert from 'node:assert/strict'
import { LoginThrottle, LOGIN_FAILED_MESSAGE, LOGIN_IP_LOCK_MESSAGE, LOGIN_USER_LOCK_MESSAGE } from './login-throttle'
import { getIp } from './decorators'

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
  assert.equal(LOGIN_USER_LOCK_MESSAGE, '登录失败次数过多,请稍后再试')
  assert.equal(LOGIN_IP_LOCK_MESSAGE, '请求过于频繁,请稍后再试')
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

test('A29:用户锁定到期后自动解除且不会立刻复锁', () => {
  LoginThrottle.reset()
  const startedAt = 1_700_000_000_000
  for (let i = 0; i < 5; i++) LoginThrottle.recordFailure('3.3.3.3', 'carol', startedAt)
  assert.notEqual(LoginThrottle.checkLocked('3.3.3.3', 'carol', startedAt), null)

  const expiredAt = startedAt + 30 * 60 * 1000
  assert.equal(LoginThrottle.checkLocked('3.3.3.3', 'carol', expiredAt), null)
  assert.equal(LoginThrottle.attempts.has(LoginThrottle.key('3.3.3.3', 'carol')), false)
  LoginThrottle.recordFailure('3.3.3.3', 'carol', expiredAt)
  assert.equal(LoginThrottle.attempts.get(LoginThrottle.key('3.3.3.3', 'carol'))?.count, 1)
  assert.equal(LoginThrottle.checkLocked('3.3.3.3', 'carol', expiredAt), null)
})

test('A29:IP 计数窗口过期后重置为 1', () => {
  LoginThrottle.reset()
  const ip = '4.4.4.4'
  const startedAt = 1_700_000_000_000
  for (let i = 0; i < 4; i++) LoginThrottle.recordFailure(ip, 'alice', startedAt)
  assert.equal(LoginThrottle.ipFailures.get(ip)?.count, 4)

  LoginThrottle.recordFailure(ip, 'alice', startedAt + LoginThrottle.IP_WINDOW_MS)
  assert.equal(LoginThrottle.ipFailures.get(ip)?.count, 1)
})

test('A29:用户计数窗口过期后重置为 1', () => {
  LoginThrottle.reset()
  const ip = '5.5.5.5'
  const startedAt = 1_700_000_000_000
  for (let i = 0; i < 4; i++) LoginThrottle.recordFailure(ip, 'alice', startedAt)

  LoginThrottle.recordFailure(ip, 'alice', startedAt + 30 * 60 * 1000)
  assert.equal(LoginThrottle.attempts.get(LoginThrottle.key(ip, 'alice'))?.count, 1)
  assert.equal(LoginThrottle.checkLocked(ip, 'alice', startedAt + 30 * 60 * 1000), null)
})

test('A29:IP 锁定到期后清桶且不会立刻复锁', () => {
  LoginThrottle.reset()
  const ip = '6.6.6.6'
  const startedAt = 1_700_000_000_000
  for (let i = 0; i < LoginThrottle.IP_FAIL_LIMIT; i++) {
    LoginThrottle.recordFailure(ip, `user_${i}`, startedAt)
  }
  assert.notEqual(LoginThrottle.checkLocked(ip, 'fresh_user', startedAt), null)

  const expiredAt = startedAt + LoginThrottle.IP_LOCK_MS
  assert.equal(LoginThrottle.checkLocked(ip, 'fresh_user', expiredAt), null)
  LoginThrottle.recordFailure(ip, 'fresh_user', expiredAt)
  assert.equal(LoginThrottle.ipFailures.get(ip)?.count, 1)
  assert.equal(LoginThrottle.checkLocked(ip, 'fresh_user', expiredAt), null)
})

test('A29:登录成功会清掉该 IP 桶', () => {
  LoginThrottle.reset()
  const ip = '7.7.7.7'
  LoginThrottle.recordFailure(ip, 'alice')
  LoginThrottle.recordFailure(ip, 'bob')
  LoginThrottle.clear(ip, 'alice')
  assert.equal(LoginThrottle.ipFailures.has(ip), false)
})

test('A29:clientIp 使用一层反代解析后的 req.ip,不会采信伪造 XFF 首段', () => {
  const makeRequest = (spoofedFirstHop: string) => ({
    ip: '198.51.100.23',
    headers: { 'x-forwarded-for': `${spoofedFirstHop}, 198.51.100.23` },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as Parameters<typeof getIp>[0]

  assert.equal(getIp(makeRequest('203.0.113.10')), '198.51.100.23')
  assert.equal(getIp(makeRequest('203.0.113.99')), '198.51.100.23')
})
