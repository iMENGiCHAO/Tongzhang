/**
 * 总经理审批阈值(A22)
 *
 * 阈值存在账套参数里。完整参数接口(GET /tenants/current/params)只对
 * md:manage / system:user 开放,普通员工会拿到 403,因此改读只读的
 * /tenants/current/expense-rule(仅返回审批阈值)。
 * 仍保留失败回退 5000,绝不把页面搞挂。
 */
import { computed, ref } from 'vue'
import { getExpenseRule } from '@/api/modules'
import {
  DEFAULT_GM_EXPENSE_THRESHOLD,
  normalizeThreshold,
  buildThresholdRuleText,
  buildClaimRuleDescription,
  buildThresholdStageLabel,
} from '@/utils/expense-threshold'

export function useGmThreshold() {
  const threshold = ref(DEFAULT_GM_EXPENSE_THRESHOLD)
  const ruleText = computed(() => buildThresholdRuleText(threshold.value))
  const ruleDescription = computed(() => buildClaimRuleDescription(threshold.value))
  const stageLabel = computed(() => buildThresholdStageLabel(threshold.value))

  /** 拉取当前账套阈值;失败(含 403)时回退默认值 */
  async function load(): Promise<void> {
    try {
      const rule = await getExpenseRule()
      threshold.value = normalizeThreshold(rule?.gmExpenseThreshold)
    } catch {
      threshold.value = DEFAULT_GM_EXPENSE_THRESHOLD
    }
  }

  return { threshold, ruleText, ruleDescription, stageLabel, load }
}
