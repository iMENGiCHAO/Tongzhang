/**
 * 生产环境建号脚本(A23):
 *
 * 背景:NODE_ENV=production 时 db:seed 默认跳过全部演示账号(见 common/seed-account-guard),
 * 系统部署后没有任何可登录账号。本脚本用于创建/重置首个管理员账号。
 *
 * 用法: pnpm exec tsx scripts/admin-create.ts --username admin --password '...' --real-name '...' [--tenant <id>] [--reset-password]
 *
 * 安全语义:
 *   - 新建账号固定 isSuper=true(引导首个管理员);
 *   - 已存在账号必须显式 --reset-password 才会重置,且只改密码与姓名,
 *     不改动角色/超管标记/状态(避免脚本把普通账号误提升为超管);
 *   - 密码强度不足只警告不阻断(与系统用户管理 MinLength(6) 策略一致)。
 */
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { parseAdminArgs, passwordCheck, adminCreateUsage } from '../src/common/admin-create'

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(adminCreateUsage())
    return
  }
  let args: ReturnType<typeof parseAdminArgs>
  try {
    args = parseAdminArgs(argv)
  } catch (e) {
    console.error(`[admin-create] 参数错误: ${(e as Error).message}`)
    console.error(adminCreateUsage())
    process.exitCode = 1
    return
  }
  // A31:密码策略强制(与系统内创建/重置同一套标准),不通过直接退出
  const pol = passwordCheck(args)
  if (!pol.ok) {
    console.error('[admin-create] 密码不满足安全要求:')
    for (const e of pol.errors) console.error(`  - ${e}`)
    process.exitCode = 1
    return
  }

  const prisma = new PrismaClient()
  try {
    const existing = await prisma.user.findUnique({ where: { username: args.username } })
    if (existing && !args.resetPassword) {
      console.error(
        `[admin-create] 用户已存在: ${args.username} (id=${existing.id})。如需重置密码请加 --reset-password。`,
      )
      process.exitCode = 1
      return
    }

    let user: { id: number; username: string; isSuper: boolean }
    if (existing) {
      // 重置:只改密码与姓名,不动 isSuper/status/角色
      user = await prisma.user.update({
        where: { id: existing.id },
        data: {
          passwordHash: bcrypt.hashSync(args.password, 10),
          realName: args.realName,
        },
      })
      console.log(
        `[admin-create] 已重置密码: ${user.username} (id=${user.id}, isSuper=${user.isSuper})`,
      )
    } else {
      user = await prisma.user.create({
        data: {
          username: args.username,
          passwordHash: bcrypt.hashSync(args.password, 10),
          realName: args.realName,
          isSuper: true,
          status: 1,
        },
      })
      console.log(`[admin-create] 已创建管理员: ${user.username} (id=${user.id}, isSuper=true)`)
    }

    // 关联 ADMIN 角色(生产 seed 已创建角色;缺失时提示先跑 seed)
    const role = await prisma.role.findUnique({ where: { code: 'ADMIN' } })
    if (role) {
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        update: {},
        create: { userId: user.id, roleId: role.id },
      })
    } else {
      console.warn('[admin-create][警告] 未找到 ADMIN 角色,请先运行 pnpm run db:seed 初始化角色')
    }

    if (args.tenantId !== undefined) {
      const t = await prisma.tenant.findUnique({ where: { id: args.tenantId } })
      if (!t) {
        console.error(`[admin-create] 账套不存在: id=${args.tenantId}`)
        process.exitCode = 1
        return
      }
      await prisma.userTenant.upsert({
        where: { userId_tenantId: { userId: user.id, tenantId: t.id } },
        update: { isDefault: true },
        create: { userId: user.id, tenantId: t.id, isDefault: true },
      })
      console.log(`[admin-create] 已关联账套: ${t.name} (id=${t.id})`)
    }

    console.log('[admin-create] 完成。')
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error('[admin-create] 失败:', (e as Error)?.message ?? e)
  process.exitCode = 1
})
