/**
 * 生产建号脚本共享逻辑(A23):
 *
 * 生产环境(NODE_ENV=production)seed 默认跳过演示账号,系统会没有可登录账号。
 * scripts/admin-create.ts 用这里的纯函数解析命令行参数并创建首个管理员。
 * 拆成纯函数便于单测(测试运行器只扫描 src/ 下的 *.test.ts)。
 *
 * A31:密码校验统一走 common/password-policy(≥12 位 + 三类字符 + 弱口令黑名单),
 * 与系统内创建/重置同一套标准。
 */

import { validatePassword, passwordPolicyMessage } from './password-policy'

export interface AdminCreateArgs {
  username: string
  password: string
  realName: string
  tenantId?: number
  resetPassword: boolean
}

const USERNAME_RE = /^[A-Za-z0-9_]{2,64}$/

function requireValue(argv: string[], flag: string): string {
  const i = argv.indexOf(flag)
  if (i === -1 || i + 1 >= argv.length) {
    throw new Error(`缺少必填参数 ${flag} <值>`)
  }
  return argv[i + 1]
}

/** 解析并校验命令行参数;非法输入直接抛错(message 含用法提示关键参数名) */
export function parseAdminArgs(argv: string[]): AdminCreateArgs {
  const known = new Set(['--username', '--password', '--real-name', '--tenant', '--reset-password'])
  for (const a of argv) {
    if (a === '--reset-password') continue
    if (known.has(a)) continue
    // 跳过已知参数的值
    const idx = argv.indexOf(a)
    void idx
    if (!a.startsWith('--')) continue // 参数值
    if (!known.has(a)) throw new Error(`未知参数: ${a}`)
  }
  // 上面只做了未知参数检查;这里逐个取值并校验
  const username = requireValue(argv, '--username')
  if (!USERNAME_RE.test(username)) {
    throw new Error('用户名只能包含字母/数字/下划线,长度 2-64')
  }
  const password = requireValue(argv, '--password')
  // A31:与系统内创建/重置共用同一套密码策略
  const pol = validatePassword(password)
  if (!pol.ok) {
    throw new Error(passwordPolicyMessage(pol.errors))
  }
  const realName = requireValue(argv, '--real-name')
  if (!realName.trim()) {
    throw new Error('姓名不能为空(--real-name)')
  }
  const tenant: { tenantId?: number } = {}
  const ti = argv.indexOf('--tenant')
  if (ti !== -1) {
    const raw = argv[ti + 1]
    if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) < 1) {
      throw new Error('--tenant 必须为正整数账套 id')
    }
    tenant.tenantId = Number(raw)
  }
  return {
    username,
    password,
    realName: realName.trim(),
    tenantId: tenant.tenantId,
    resetPassword: argv.includes('--reset-password'),
  }
}

/** 密码策略校验结果(创建前调用,不通过必须退出;保留导出供测试断言) */
export function passwordCheck(a: AdminCreateArgs): { ok: boolean; errors: string[] } {
  return validatePassword(a.password)
}

/** 用法说明(scripts/admin-create.ts 的 --help 与错误提示共用) */
export function adminCreateUsage(): string {
  return [
    '用法: pnpm exec tsx scripts/admin-create.ts --username <用户名> --password <密码> --real-name <姓名> [--tenant <账套id>] [--reset-password]',
    '',
    '  --username        必填,字母/数字/下划线,2-64 位',
    '  --password        必填,≥12 位且含大写/小写/数字/符号中至少三类',
    '  --real-name       必填,显示姓名',
    '  --tenant          可选,同时把账号关联到指定账套',
    '  --reset-password  可选,账号已存在时重置其密码与姓名(不改动角色/超管标记/状态)',
    '',
    '示例: pnpm exec tsx scripts/admin-create.ts --username admin --password \'S3cret!2026\' --real-name 系统管理员',
  ].join('\n')
}
