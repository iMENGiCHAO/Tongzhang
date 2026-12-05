<template>
  <div class="payroll-page">
    <PageHeader :icon="Coin" icon-tone="brand" title="工资核算" sub="月度工资批次 · 计提/发放自动生成凭证 · 与凭证引擎同源校验">
      <template #actions>
        <div class="payroll-actions">
          <el-select v-model="year" class="payroll-year" ariaLabel="工资年度" :loading="periodLoading" style="width:100px" @change="onYearChange">
            <el-option v-for="y in yearOptions" :key="y" :value="y" :label="`${y} 年`" />
          </el-select>
          <el-select v-model="month" class="payroll-month" ariaLabel="工资月份" :loading="periodLoading" style="width:90px" @change="load">
            <el-option v-for="p in monthOptions" :key="p.id" :value="p.month" :label="`${p.month} 月`" />
          </el-select>
          <el-button class="payroll-refresh" :icon="Refresh" :loading="loading" @click="retryLoad">加载/初始化</el-button>
          <el-button v-if="batch && batch.status === 1" class="save-payroll" type="primary" :icon="Check" :loading="saving" :disabled="!canSave" @click="onSave">保存工资单</el-button>
          <el-button v-if="batch && batch.status === 1" class="workflow-button" type="warning" :icon="Plus" :disabled="!canAccrue" @click="onAccrue">计提工资</el-button>
          <el-button v-if="batch && batch.status === 2" class="workflow-button" type="success" :icon="Wallet" @click="onPay">发放工资</el-button>
        </div>
      </template>
    </PageHeader>

    <div v-if="error" class="payroll-error" role="alert">
      <span>{{ error }}</span>
      <el-button class="payroll-retry" size="small" :loading="loading || periodLoading" @click="retryLoad">重试</el-button>
    </div>

    <SectionCard :padless="true">
      <template #title>
        <span>{{ year || '—' }} 年 {{ month || '—' }} 月工资单</span>
        <el-tag v-if="batch" :type="batch.status === 1 ? 'info' : batch.status === 2 ? 'warning' : 'success'" effect="plain" style="margin-left:12px">
          {{ batch.status === 1 ? '编辑中' : batch.status === 2 ? '已计提' : '已发放' }}
        </el-tag>
      </template>
      <template #actions>
        <button v-if="batch?.accrueVoucherId" type="button" class="v-link" @click="gotoVoucher(batch.accrueVoucherId)">计提凭证 #{{ batch.accrueVoucherId }}</button>
        <button v-if="batch?.payVoucherId" type="button" class="v-link" @click="gotoVoucher(batch.payVoucherId)">发放凭证 #{{ batch.payVoucherId }}</button>
      </template>

      <el-alert
        v-if="batch && batch.status === 1 && !saved"
        class="payroll-tip"
        type="info"
        :closable="false"
        show-icon
        title="计提分录:借 管理费用-工资(560204) / 贷 应付职工薪酬(2211);发放分录:借 2211 / 贷 银行存款 实发 + 其他应付款 代扣(未缴暂挂)"
      />
      <div v-if="saveError" class="save-error" role="alert">{{ saveError }}</div>

      <el-table v-loading="loading" :data="rows" class="payroll-table" show-summary :summary-method="sumRow">
        <el-table-column label="员工" min-width="140">
          <template #default="{ row }">{{ row.employee?.name }} <span class="emp-code">{{ row.employee?.code }}</span></template>
        </el-table-column>
        <el-table-column label="应发合计" min-width="130">
          <template #default="{ row }">
            <el-input-number v-if="editable" v-model="row.gross" :min="0" :precision="2" :controls="false" size="small" class="num" @update:model-value="calcNet(row as PayrollRow)" />
            <span v-else class="num-cell">{{ fmtMoney(row.gross) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="代扣社保" min-width="120">
          <template #default="{ row }">
            <el-input-number v-if="editable" v-model="row.socialIns" :min="0" :precision="2" :controls="false" size="small" class="num" @update:model-value="calcNet(row as PayrollRow)" />
            <span v-else class="num-cell">{{ fmtMoney(row.socialIns) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="代扣个税" min-width="120">
          <template #default="{ row }">
            <el-input-number v-if="editable" v-model="row.tax" :min="0" :precision="2" :controls="false" size="small" class="num" @update:model-value="calcNet(row as PayrollRow)" />
            <span v-else class="num-cell">{{ fmtMoney(row.tax) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="其他扣款" min-width="120">
          <template #default="{ row }">
            <el-input-number v-if="editable" v-model="row.otherDed" :min="0" :precision="2" :controls="false" size="small" class="num" @update:model-value="calcNet(row as PayrollRow)" />
            <span v-else class="num-cell">{{ fmtMoney(row.otherDed) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="实发" min-width="120" align="right">
          <template #default="{ row }"><span class="num-cell net">{{ fmtMoney(row.net) }}</span></template>
        </el-table-column>
        <template #empty>
          <EmptyState title="暂无工资批次" description="选择年月后点击「加载/初始化」按在册员工生成工资单" />
        </template>
      </el-table>

      <div class="payroll-mobile-list">
        <article v-for="row in rows" :id="`payroll-employee-${row.employeeId}`" :key="row.employeeId" class="payroll-mobile-card">
          <div class="employee-head">
            <strong>{{ row.employee?.name }}</strong>
            <span class="emp-code">{{ row.employee?.code }}</span>
          </div>
          <label class="payroll-field gross-input"><span>应发合计</span>
            <el-input-number v-model="row.gross" :min="0" :precision="2" :controls="false" :disabled="!editable" @update:model-value="calcNet(row)" />
          </label>
          <label class="payroll-field social-input"><span>代扣社保</span>
            <el-input-number v-model="row.socialIns" :min="0" :precision="2" :controls="false" :disabled="!editable" @update:model-value="calcNet(row)" />
          </label>
          <label class="payroll-field tax-input"><span>代扣个税</span>
            <el-input-number v-model="row.tax" :min="0" :precision="2" :controls="false" :disabled="!editable" @update:model-value="calcNet(row)" />
          </label>
          <label class="payroll-field other-input"><span>其他扣款</span>
            <el-input-number v-model="row.otherDed" :min="0" :precision="2" :controls="false" :disabled="!editable" @update:model-value="calcNet(row)" />
          </label>
          <div class="mobile-net"><span>实发</span><strong class="num-cell">{{ fmtMoney(row.net) }}</strong></div>
          <div v-if="row.net < 0" class="net-error" role="alert">实发不能为负，请检查代扣金额</div>
        </article>
        <EmptyState v-if="!loading && !error && !rows.length" title="暂无工资批次" description="选择年月后点击「加载/初始化」按在册员工生成工资单" />
      </div>
      <div class="payroll-totals" aria-label="工资合计">
        <span>应发合计 <strong>{{ fmtMoney(totals.gross) }}</strong></span>
        <span>代扣社保 <strong>{{ fmtMoney(totals.socialIns) }}</strong></span>
        <span>代扣个税 <strong>{{ fmtMoney(totals.tax) }}</strong></span>
        <span>其他扣款 <strong>{{ fmtMoney(totals.otherDed) }}</strong></span>
        <span class="total-net">实发合计 <strong>{{ fmtMoney(totals.net) }}</strong></span>
      </div>
    </SectionCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElLoading, ElMessage, ElMessageBox } from 'element-plus'
import { Coin, Refresh, Check, Plus, Wallet } from '@element-plus/icons-vue'
import { useRouter } from 'vue-router'
import { payrollBatch, payrollSaveItems, payrollAccrue, payrollPay, periodList } from '@/api/modules'
import type { PeriodRow } from '@/api/modules'
import { fmtMoney } from '@/utils/format'
import PageHeader from '@/components/PageHeader.vue'
import SectionCard from '@/components/SectionCard.vue'
import EmptyState from '@/components/EmptyState.vue'

interface PayrollRow {
  employeeId: number
  employee?: { name?: string; code?: string }
  gross: number
  socialIns: number
  tax: number
  otherDed: number
  net: number
}

const vLoading = ElLoading.directive
const router = useRouter()
const year = ref<number | null>(null)
const month = ref<number | null>(null)
const periods = ref<PeriodRow[]>([])
const periodLoading = ref(false)
const loading = ref(false)
const saving = ref(false)
const batch = ref<any>(null)
const rows = ref<PayrollRow[]>([])
const saved = ref(false)
const error = ref('')
const saveError = ref('')
const loadedPeriodKey = ref('')
let requestSeq = 0

const editable = computed(() => batch.value?.status === 1)
const yearOptions = computed(() => [...new Set(periods.value.map((p) => p.year))].sort((a, b) => b - a))
const monthOptions = computed(() => periods.value.filter((p) => p.year === year.value).sort((a, b) => a.month - b.month))
const requestedKey = computed(() => year.value && month.value ? `${year.value}-${month.value}` : '')
const hasInvalidNet = computed(() => rows.value.some((row) => {
  const amounts = [row.gross, row.socialIns, row.tax, row.otherDed]
  return row.net < 0 || amounts.some((value) => !Number.isFinite(Number(value)) || Number(value) < 0)
}))
const totals = computed(() => rows.value.reduce((sum, row) => ({
  gross: sum.gross + Number(row.gross || 0),
  socialIns: sum.socialIns + Number(row.socialIns || 0),
  tax: sum.tax + Number(row.tax || 0),
  otherDed: sum.otherDed + Number(row.otherDed || 0),
  net: sum.net + Number(row.net || 0),
}), { gross: 0, socialIns: 0, tax: 0, otherDed: 0, net: 0 }))
const canSave = computed(() => editable.value && rows.value.length > 0 && !hasInvalidNet.value && !loading.value)
const canAccrue = computed(() => saved.value && totals.value.gross > 0 && !hasInvalidNet.value)

function calcNet(row: PayrollRow) {
  row.net = Math.round((Number(row.gross || 0) - Number(row.socialIns || 0) - Number(row.tax || 0) - Number(row.otherDed || 0)) * 100) / 100
}

function sumRow({ data }: { data: PayrollRow[] }): string[] {
  return ['合计', fmtMoney(totals.value.gross), fmtMoney(totals.value.socialIns), fmtMoney(totals.value.tax), fmtMoney(totals.value.otherDed), fmtMoney(totals.value.net)]
}

function selectDefaultPeriod() {
  const open = periods.value.filter((p) => p.status === 1).sort((a, b) => a.year * 12 + a.month - b.year * 12 - b.month)
  const ordered = [...periods.value].sort((a, b) => a.year * 12 + a.month - b.year * 12 - b.month)
  const selected = open[0] || ordered[ordered.length - 1]
  year.value = selected?.year ?? null
  month.value = selected?.month ?? null
}

async function loadPeriods() {
  periodLoading.value = true
  error.value = ''
  try {
    const res = await periodList()
    periods.value = res?.list || []
    if (!requestedKey.value || !periods.value.some((p) => p.year === year.value && p.month === month.value)) {
      selectDefaultPeriod()
    }
    if (requestedKey.value) await load()
  } catch {
    batch.value = null
    rows.value = []
    error.value = '会计期间加载失败，请检查网络后重试。'
  } finally {
    periodLoading.value = false
  }
}

async function onYearChange() {
  if (!monthOptions.value.some((p) => p.month === month.value)) {
    month.value = monthOptions.value[0]?.month ?? null
  }
  await load()
}

async function load() {
  const seq = ++requestSeq
  if (!requestedKey.value) return
  const key = requestedKey.value
  if (loadedPeriodKey.value && loadedPeriodKey.value !== key) {
    batch.value = null
    rows.value = []
    loadedPeriodKey.value = ''
  }
  error.value = ''
  saveError.value = ''
  loading.value = true
  try {
    const res: any = await payrollBatch(year.value!, month.value!)
    if (seq !== requestSeq) return
    batch.value = res
    rows.value = (res?.items || []).map((it: any) => ({
      employeeId: Number(it.employeeId),
      employee: it.employee,
      gross: Number(it.gross),
      socialIns: Number(it.socialIns),
      tax: Number(it.tax),
      otherDed: Number(it.otherDed),
      net: Number(it.net),
    }))
    loadedPeriodKey.value = key
    saved.value = rows.value.some((row) => row.gross > 0)
  } catch {
    if (seq !== requestSeq) return
    error.value = loadedPeriodKey.value === key && rows.value.length
      ? '工资数据刷新失败，已保留上次成功数据。请重试。'
      : '工资数据加载失败，请检查网络后重试。'
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

async function retryLoad() {
  if (requestedKey.value) await load()
  else await loadPeriods()
}

async function onSave() {
  if (!batch.value || !canSave.value) return
  saving.value = true
  saveError.value = ''
  try {
    await payrollSaveItems(batch.value.id, rows.value.map((row) => ({
      employeeId: row.employeeId,
      gross: row.gross || 0,
      socialIns: row.socialIns || 0,
      tax: row.tax || 0,
      otherDed: row.otherDed || 0,
    })))
    ElMessage.success('工资单已保存')
    saved.value = true
    await load()
  } catch {
    saveError.value = '工资单保存失败，当前编辑内容已保留。请检查金额后重试。'
  } finally {
    saving.value = false
  }
}

async function onAccrue() {
  if (!batch.value || !canAccrue.value) return
  try {
    await ElMessageBox.confirm('将生成计提凭证(借 管理费用-工资 / 贷 应付职工薪酬)并提交审核,确认计提?', '工资计提', { type: 'warning' })
  } catch { return }
  try {
    const res: any = await payrollAccrue(batch.value.id)
    ElMessage.success(`计提完成,凭证已提交审核(单号 ${res?.voucher?.no ?? ''})`)
    await load()
  } catch { /* 拦截器已提示 */ }
}

async function onPay() {
  if (!batch.value) return
  try {
    await ElMessageBox.confirm('将生成发放凭证(借 应付职工薪酬 / 贷 银行存款+其他应付款)并提交审核,确认发放?', '工资发放', { type: 'warning' })
  } catch { return }
  try {
    const res: any = await payrollPay(batch.value.id)
    ElMessage.success(`发放完成,凭证已提交审核(单号 ${res?.voucher?.no ?? ''})`)
    await load()
  } catch { /* 拦截器已提示 */ }
}

function gotoVoucher(id: number) {
  router.push(`/vouchers/${id}/edit`)
}

onMounted(loadPeriods)
</script>

<style scoped>
.payroll-page { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.payroll-page :deep(.page-header-text),
.payroll-page :deep(.page-header-title-row) { min-width: 0; }
.payroll-page :deep(.page-header-title-row > div:last-child) { min-width: 0; }
.payroll-page :deep(.page-header-sub) { overflow-wrap: anywhere; }
.payroll-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.payroll-tip { margin: 12px 16px; width: auto; }
.payroll-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--fm-danger);
  border-radius: var(--fm-radius-sm);
  background: var(--fm-danger-soft);
  color: var(--fm-danger-ink);
}
.save-error { margin: 0 16px 12px; color: var(--fm-danger); font-size: 13px; }
.payroll-mobile-list, .payroll-totals { display: none; }
.emp-code { color: var(--fm-text-3); font-size: 12px; margin-left: 6px; }
.num { width: 100%; }
.num-cell { font-variant-numeric: tabular-nums; }
.num-cell.net { font-weight: 700; color: var(--fm-text-1); }
.v-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
  font-size: 12px;
}
.v-link + .v-link { margin-left: 14px; }
.v-link:hover { text-decoration: underline; }

@media (max-width: 1023px) {
  .payroll-page :deep(.page-header-inner) { flex-direction: column; align-items: flex-start; padding: 20px; }
  .payroll-page :deep(.page-header-text),
  .payroll-page :deep(.page-header-title-row),
  .payroll-page :deep(.page-header-actions) { width: 100%; }
}

@media (max-width: 767px) {
  .payroll-table { display: none; }
  .payroll-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
  .payroll-year, .payroll-month { width: 100% !important; min-width: 0; }
  .payroll-actions :deep(.el-button) { width: 100%; margin: 0; }
  .payroll-refresh, .save-payroll, .workflow-button { grid-column: 1 / -1; }
  .payroll-mobile-list { display: flex; flex-direction: column; gap: 12px; padding: 0 12px 12px; }
  .payroll-mobile-card {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    padding: 14px;
    border: 1px solid var(--fm-border-soft);
    border-radius: var(--fm-radius-sm);
    background: var(--fm-bg-elevated);
  }
  .employee-head { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; color: var(--fm-text-1); }
  .employee-head .emp-code { margin-left: 0; }
  .payroll-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; color: var(--fm-text-2); font-size: 12px; }
  .payroll-field :deep(.el-input-number) { width: 100%; }
  .mobile-net { grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; padding-top: 10px; border-top: 1px solid var(--fm-border-soft); }
  .mobile-net strong { font-size: 18px; }
  .net-error { grid-column: 1 / -1; color: var(--fm-danger); font-size: 12px; }
  .payroll-totals {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin: 0 12px 12px;
    padding: 12px;
    border-radius: var(--fm-radius-sm);
    background: var(--fm-bg-muted);
    color: var(--fm-text-2);
    font-size: 12px;
  }
  .payroll-totals span { display: flex; flex-direction: column; gap: 4px; }
  .payroll-totals strong { color: var(--fm-text-1); font-variant-numeric: tabular-nums; }
  .payroll-totals .total-net { grid-column: 1 / -1; flex-direction: row; align-items: center; justify-content: space-between; }
  .payroll-error { align-items: flex-start; }
}
</style>
