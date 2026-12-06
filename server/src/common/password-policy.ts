/**
 * 统一密码策略(A31):创建用户、重置密码、修改本人密码、生产建号脚本共用同一套规则。
 * 旧策略仅「长度 ≥6」,6 位纯数字口令在离线爆破下形同虚设。
 * 演示账号由 seed 门控单独灌入,不经过本策略。
 */
export const PASSWORD_MIN_LENGTH = 12

// 常见弱口令黑名单(即使满足长度与类别也拒绝;全部小写比较)
const COMMON_WEAK = new Set([
  '123456', '12345678', '123456789', '1234567890', 'password', 'password1', 'password123',
  'qwerty', 'qwerty123', 'abc123', 'abc123456', '111111', '123123', '121212', '112233',
  'admin123', 'admin888', 'admin666', 'root123', 'letmein', 'monkey', 'dragon', 'welcome',
  'iloveyou', 'a123456', 'a12345678', 'passw0rd', 'p@ssw0rd', 'qazwsx', 'qazwsxedc',
  '000000', '654321', '666666', '888888', '999999', 'asdfgh', 'zxcvbnm', '1q2w3e4r',
  'qwertyuiop', 'sunshine', 'princess', 'football', 'baseball', 'master', 'shadow',
  'superman', 'batman', 'trustno1', 'hello123', 'freedom', 'whatever', 'aa123456',
  '123qwe', '1qaz2wsx', 'abcd1234', 'q1w2e3r4', 'test1234', 'test12345',
])

export interface PasswordPolicyResult {
  ok: boolean
  errors: string[]
}

export function validatePassword(pw: unknown): PasswordPolicyResult {
  const errors: string[] = []
  if (typeof pw !== 'string' || pw.length === 0) {
    return { ok: false, errors: ['密码不能为空'] }
  }
  if (pw.length < PASSWORD_MIN_LENGTH) {
    errors.push(`密码长度至少 ${PASSWORD_MIN_LENGTH} 位`)
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length
  if (classes < 3) {
    errors.push('密码需包含大写字母、小写字母、数字、符号中的至少三类')
  }
  const bare = pw.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (COMMON_WEAK.has(pw.toLowerCase()) || COMMON_WEAK.has(bare)) {
    errors.push('密码过于常见,请更换为不易猜测的口令')
  }
  return { ok: errors.length === 0, errors }
}

/** 把校验结果转成一条可读的异常文案(供 BadRequestException 使用) */
export function passwordPolicyMessage(errors: string[]): string {
  return '密码不满足安全要求:' + errors.join(';')
}
