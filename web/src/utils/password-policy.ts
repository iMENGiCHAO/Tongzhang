/** 前端与服务端共用的 A31 密码策略。服务端仍是最终裁决方。 */
export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_REQUIRED_CLASSES = 3

export interface PasswordPolicyResult {
  ok: boolean
  errors: string[]
}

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

function normalizeLeetStem(value: string): string[] {
  const normalized = value.toLowerCase()
    .replace(/[@]/g, 'a')
    .replace(/[$]/g, 's')
    .replace(/0/g, 'o')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/1/g, 'l')
  return normalized === value.toLowerCase() ? [normalized] : [normalized, normalized.replace(/l/g, 'i')]
}

const COMMON_WEAK_ROOTS = new Set(
  [...COMMON_WEAK].map((item) => item.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]+$/, '')).filter(Boolean),
)

export function validatePassword(pw: unknown): PasswordPolicyResult {
  const errors: string[] = []
  if (typeof pw !== 'string' || pw.length === 0) {
    return { ok: false, errors: ['密码不能为空'] }
  }
  if (pw.length < PASSWORD_MIN_LENGTH) {
    errors.push(`密码长度至少 ${PASSWORD_MIN_LENGTH} 位`)
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length
  if (classes < PASSWORD_REQUIRED_CLASSES) {
    errors.push('密码需包含大写字母、小写字母、数字、符号中的至少三类')
  }
  const lower = pw.toLowerCase()
  const bare = lower.replace(/[^a-z0-9]/g, '')
  const normalizedVariants = (() => {
    const bare = lower.replace(/[@]/g, 'a').replace(/[$]/g, 's').replace(/[^a-z0-9]/g, '')
    const match = bare.match(/^(.*?)(\d+)$/)
    const stem = match?.[1] ?? bare
    const suffix = match?.[2] ?? ''
    return normalizeLeetStem(stem).map((variant) => variant + suffix)
  })()
  const matchesWeak = COMMON_WEAK.has(lower) || COMMON_WEAK.has(bare) || normalizedVariants.some((candidate) =>
    COMMON_WEAK.has(candidate) || COMMON_WEAK_ROOTS.has(candidate.replace(/[0-9]+$/, '')),
  )
  if (matchesWeak) {
    errors.push('密码过于常见,请更换为不易猜测的口令')
  }
  return { ok: errors.length === 0, errors }
}

export function passwordPolicyMessage(errors: string[]): string {
  return '密码不满足安全要求:' + errors.join(';')
}
