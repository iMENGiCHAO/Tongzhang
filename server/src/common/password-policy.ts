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

/** 黑名单项去掉末尾数字后作为词根,用于拦截 password2026 / admin123 等后缀变体。 */
const COMMON_WEAK_ROOTS = new Set(
  [...COMMON_WEAK].map((item) => item.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]+$/, '')).filter(Boolean),
)


/**
 * 数字/符号替身 → 可视字母候选(A31/M2 补齐)。
 *
 * 只做「逐位兼容比较」,不做传递闭包:a 与 b 不因共享同一个替身就互相等价,
 * 避免把大量正常口令误判成弱口令。
 */
const LEET_SUBSTITUTES: Record<string, string[]> = {
  '0': ['o'],
  '1': ['l', 'i'],
  '3': ['e'],
  '4': ['a'],
  '5': ['s'],
  '6': ['b', 'g'],
  '7': ['t'],
  '8': ['a', 'b'],
  '9': ['g', 'q'],
  '@': ['a'],
  '$': ['s'],
}

/** 两个字符是否互为替身(含完全相同)。 */
function leetCompatible(a: string, b: string): boolean {
  if (a === b) return true
  const fromA = LEET_SUBSTITUTES[a]
  if (fromA && fromA.includes(b)) return true
  const fromB = LEET_SUBSTITUTES[b]
  if (fromB && fromB.includes(a)) return true
  return false
}

/** 保留 @/$ 语义符号,剔除其余符号,并去掉末尾数字后缀(数字后缀由词根规则单独处理)。 */
function leetStem(value: string): string {
  const lower = value.toLowerCase().replace(/[^a-z0-9@$]/g, '')
  const match = lower.match(/^(.*?)(\d+)$/)
  return match ? match[1] : lower
}

/** 黑名单词条统一去符号并去掉末尾数字(与词根规则同构)。 */
function protectedStems(): string[] {
  const stems = new Set<string>()
  for (const item of COMMON_WEAK) {
    const stem = item.toLowerCase().replace(/[^a-z0-9@$]/g, '').replace(/[0-9]+$/, '')
    if (stem) stems.add(stem)
  }
  return [...stems]
}

/** 逐位比较:口令词干是否与任一黑名单词条互为 leet 变体。 */
function matchesWeakByLeet(value: string): boolean {
  const stem = leetStem(value)
  if (!stem) return false
  return protectedStems().some((word) =>
    word.length === stem.length && [...word].every((ch, index) => leetCompatible(ch, stem[index])),
  )
}
/** 符号替身只按指定字母归一化;1 可代表 l 或 i。 */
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

/** 只归一化词根里的 leet 替身,末尾数字保留为后缀。 */
function leetRootVariants(value: string): string[] {
  const lower = value.toLowerCase()
  const match = lower.match(/^(.*?)(\d+)$/)
  const stem = match?.[1] ?? lower
  const suffix = match?.[2] ?? ''
  return normalizeLeetStem(stem).map((variant) => variant + suffix)
}

/** 候选去掉符号后的词根;仅允许在完整词根上做 leet 归一化,避免生成伪前缀。 */
function normalizedBareRoots(value: string): string[] {
  const lower = value.toLowerCase()
  const symbolNormalized = lower.replace(/[@]/g, 'a').replace(/[$]/g, 's')
  const bare = symbolNormalized.replace(/[^a-z0-9]/g, '')
  return leetRootVariants(bare)
}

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
  const lower = pw.toLowerCase()
  const bare = lower.replace(/[^a-z0-9]/g, '')
  const normalizedVariants = normalizedBareRoots(pw)
  const matchesWeak = COMMON_WEAK.has(lower) || COMMON_WEAK.has(bare) || normalizedVariants.some((candidate) =>
    COMMON_WEAK.has(candidate) || COMMON_WEAK_ROOTS.has(candidate.replace(/[0-9]+$/, '')),
  ) || matchesWeakByLeet(pw)
  if (matchesWeak) {
    errors.push('密码过于常见,请更换为不易猜测的口令')
  }
  return { ok: errors.length === 0, errors }
}

/** 把校验结果转成一条可读的异常文案(供 BadRequestException 使用) */
export function passwordPolicyMessage(errors: string[]): string {
  return '密码不满足安全要求:' + errors.join(';')
}
