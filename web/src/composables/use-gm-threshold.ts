/**
 * 总经理审批阈值(A22)
 *
 * 阈值存在账套参数里(GET /tenants/current/params),但该接口要求
 * md:manage / system:user 权限,普通员工会拿到 403。
 * 所以这里:能取到就用真实值,取不到就回落到默认 5000,绝不把页面搞挂。
 */
import { computed, ref } from 'vue'
import { getCurrentParams } from '@/api/modules'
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
      const params = await getCurrentParams()
      threshold.value = normalizeThreshold(params?.gmExpenseThreshold)
    } catch {
      threshold.value = DEFAULT_GM_EXPENSE_THRESHOLD
    }
  }

  return { threshold, ruleText, ruleDescription, stageLabel, load }
}
