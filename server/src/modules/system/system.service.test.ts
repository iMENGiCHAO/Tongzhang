import test from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import { ForbiddenException } from '@nestjs/common'
import { SystemService } from './system.service'
import { SystemController } from './system.controller'
import { ALL_PERMS, ROLE_PRESETS } from '../../constants/master-data'
import type { SessionUser } from '../../common/decorators'

/**
 * system.service 用户写操作权限护栏(单元测试,模拟 prisma,不触库):
 *  - isSuper 仅当前全局超管可设置,普通租户管理员不得自我/他人提权
 *  - resetPassword 不得作用于权限高于自己的账号(超管不可被非超管重置)
 *  - 原有用户管理功能(普通用户增改、密码重置)保持可用
 */
const SUPER: SessionUser = { uid: 1, tid: 0, username: 'admin', realName: '系统管理员', isSuper: true, perms: [] }
const TENANT_ADMIN: SessionUser = { uid: 2, tid: 1, username: 'tenantadmin', realName: '租户管理员', isSuper: false, perms: ['system:user'] }

function makeHarness(users: Record<number, Record<string, unknown>> = {}, links?: Record<number, number[]>) {
  const calls: { userCreate: any[]; userUpdate: any[]; txUserUpdate: any[]; roleCreate: any[]; roleUpdate: any[] } = {
    userCreate: [], userUpdate: [], txUserUpdate: [], roleCreate: [], roleUpdate: [],
  }
  const tx = {
    user: {
      update: async (a: any) => { calls.txUserUpdate.push(a); return { id: a.where.id, ...(users[a.where.id] ?? {}), ...a.data } },
      findUnique: async ({ where }: any) => users[where.id] ?? null,
    },
    userRole: { deleteMany: async () => {}, createMany: async () => {} },
    userTenant: { deleteMany: async () => {}, createMany: async () => {} },
  }
  const prisma = {
    user: {
      findUnique: async ({ where }: any) => (where.id !== undefined ? users[where.id] ?? null : null),
      create: async ({ data }: any) => { calls.userCreate.push(data); return { id: 99, ...data } },
      update: async (a: any) => { calls.userUpdate.push(a); return { id: a.where.id, ...(users[a.where.id] ?? {}), ...a.data } },
    },
    userTenant: {
      findFirst: async ({ where }: any) => {
        const map = links ?? Object.fromEntries(Object.keys(users).map((k) => [Number(k), [1]]))
        return (map[where.userId] ?? []).includes(where.tenantId) ? { id: 1 } : null
      },
    },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    role: {
      findUnique: async () => null,
      create: async ({ data }: any) => { calls.roleCreate.push(data); return { id: 9, ...data } },
      update: async (a: any) => { calls.roleUpdate.push(a); return { id: a.where.id, ...a.data } },
    },
  }
  return { svc: new SystemService(prisma as any, {} as any), calls }
}

// ---------- 缺陷1:isSuper 自我提权 ----------

test('非超管创建用户不得赋予 isSuper(防提权)', async () => {
  const { svc, calls } = makeHarness()
  await assert.rejects(
    svc.createUser({ username: 'hacker', password: 'Str0ng#Pass2026', realName: '越权者', isSuper: true }, TENANT_ADMIN),
    ForbiddenException,
  )
  assert.equal(calls.userCreate.length, 0, '被拒绝的请求不得写入用户表')
})

test('非超管更新用户(含自己)不得提权为超管', async () => {
  const { svc, calls } = makeHarness({ 2: { id: 2, isSuper: false } })
  await assert.rejects(svc.updateUser(2, { isSuper: true }, TENANT_ADMIN), ForbiddenException)
  assert.equal(calls.txUserUpdate.length, 0, '被拒绝的请求不得更新用户表')
})

test('非超管更新不得降级超管账号(isSuper 被剥离)', async () => {
  const { svc, calls } = makeHarness({ 1: { id: 1, isSuper: true } })
  await svc.updateUser(1, { isSuper: false, realName: '试探' }, TENANT_ADMIN)
  assert.equal(calls.txUserUpdate[0].data.isSuper, undefined, '非超管不能改动 isSuper 字段')
  assert.equal(calls.txUserUpdate[0].data.realName, '试探')
})

test('超管创建用户可设置 isSuper', async () => {
  const { svc, calls } = makeHarness()
  await svc.createUser({ username: 'boss', password: 'Str0ng#Pass2026', realName: '新超管', isSuper: true }, SUPER)
  assert.equal(calls.userCreate[0].isSuper, true)
})

test('超管更新用户仍可赋予 isSuper', async () => {
  const { svc, calls } = makeHarness({ 3: { id: 3, isSuper: false } })
  await svc.updateUser(3, { isSuper: true }, SUPER)
  assert.equal(calls.txUserUpdate[0].data.isSuper, true)
})

// ---------- 缺陷1附带:原有用户管理功能保持 ----------

test('非超管创建普通用户仍可用(isSuper 默认 false)', async () => {
  const { svc, calls } = makeHarness()
  const u: any = await svc.createUser({ username: 'clerk', password: 'Str0ng#Pass2026', realName: '普通用户' }, TENANT_ADMIN)
  assert.equal(u.id, 99)
  assert.equal(calls.userCreate[0].isSuper, false)
})

test('非超管更新普通用户其他字段仍可用', async () => {
  const { svc, calls } = makeHarness({ 3: { id: 3, isSuper: false } })
  await svc.updateUser(3, { realName: '改名' }, TENANT_ADMIN)
  assert.equal(calls.txUserUpdate[0].data.realName, '改名')
})

// ---------- 缺陷1:resetPassword 越权 ----------

test('非超管不能重置超管密码', async () => {
  const { svc, calls } = makeHarness({ 1: { id: 1, username: 'admin', isSuper: true } })
  await assert.rejects(svc.resetPassword(1, 'N3w#Pass#2026', TENANT_ADMIN), ForbiddenException)
  assert.equal(calls.userUpdate.length, 0, '被拒绝的重置不得改写密码')
})

test('非超管可重置普通用户密码(原有功能)', async () => {
  const { svc, calls } = makeHarness({ 3: { id: 3, isSuper: false } })
  const res = await svc.resetPassword(3, 'N3w#Pass#2026', TENANT_ADMIN)
  assert.deepEqual(res, { ok: true })
  assert.equal(bcrypt.compareSync('N3w#Pass#2026', calls.userUpdate[0].data.passwordHash as string), true)
})

test('超管可重置任意用户密码', async () => {
  const { svc, calls } = makeHarness({ 3: { id: 3, isSuper: false } })
  const res = await svc.resetPassword(3, 'N3w#Pass#2026', SUPER)
  assert.deepEqual(res, { ok: true })
  assert.equal(calls.userUpdate.length, 1)
})

// ---------- 控制器接线:当前登录人必须传入写操作 ----------

test('控制器将当前登录人传入用户写操作(权限判定依据)', async () => {
  const captured: Record<string, SessionUser | undefined> = {}
  const fakeSvc: any = {
    createUser: async (_d: any, actor: SessionUser) => { captured.create = actor; return {} },
    updateUser: async (_i: number, _d: any, actor: SessionUser) => { captured.update = actor; return {} },
    resetPassword: async (_i: number, _p: string, actor: SessionUser) => { captured.reset = actor; return {} },
  }
  const ctl = new SystemController(fakeSvc, {} as any)
  const dto: any = { username: 'x', password: 'Str0ng#Pass2026', realName: 'x' }
  await ctl.createUser(TENANT_ADMIN, dto)
  await ctl.updateUser(3, { realName: 'y' } as any, TENANT_ADMIN)
  await ctl.resetPassword(3, { password: 'N3w#Pass#2026' }, TENANT_ADMIN)
  assert.equal(captured.create?.uid, 2)
  assert.equal(captured.update?.uid, 2)
  assert.equal(captured.reset?.uid, 2)
})

// ---------- 缺陷2:payroll:manage 权限目录缺失 ----------

test('权限目录包含 payroll:manage 且无重复', () => {
  assert.ok(ALL_PERMS.includes('payroll:manage'), 'ALL_PERMS 缺少 payroll:manage(CFO/ACCOUNTANT 预置在用)')
  assert.equal(new Set(ALL_PERMS).size, ALL_PERMS.length, '权限目录不得有重复码')
})

test('通知中心权限码必须在目录中且不重复', () => {
  assert.equal(ALL_PERMS.filter((p) => p === 'notification:view').length, 1, 'notification:view 应恰好出现一次')
  for (const preset of ROLE_PRESETS) {
    if (preset.perms === 'ALL') continue
    assert.ok(preset.perms.includes('notification:view'), `${preset.code} 预置角色应能看到通知中心`)
  }
})

test('规则引擎权限码在目录中且唯一', () => {
  assert.equal(ALL_PERMS.filter((p) => p === 'automation:manage').length, 1)
})

test('角色可保存含 payroll:manage 的权限集', async () => {
  const a = makeHarness()
  await a.svc.createRole({ code: 'cfo_x', name: '财务主管X', permissions: ['payroll:manage', 'voucher:create'] })
  const b = makeHarness()
  await b.svc.updateRole(1, { permissions: ['payroll:manage'] })
  assert.equal(b.calls.roleUpdate.length, 1)
})

// ---------- 缺陷2:跨账套重置密码 ----------

test('非超管不能重置其他账套用户密码', async () => {
  const { svc, calls } = makeHarness(
    { 7: { id: 7, isSuper: false } },
    { 7: [2] },
  )
  await assert.rejects(
    svc.resetPassword(7, 'N3w#Pass#2026', TENANT_ADMIN),
    ForbiddenException,
  )
  assert.equal(calls.userUpdate.length, 0, '跨账套重置不得写入')
})

test('非超管可重置本账套用户密码(归属校验后仍可用)', async () => {
  const { svc } = makeHarness({ 3: { id: 3, isSuper: false } }, { 3: [1] })
  const r = await svc.resetPassword(3, 'N3w#Pass#2026', TENANT_ADMIN)
  assert.equal(r.ok, true)
})
