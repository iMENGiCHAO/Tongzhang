<template>
  <div class="bs-page" :aria-busy="loading || periodLoading">
    <PageHeader
      :icon="Notebook"
      icon-tone="brand"
      title="资产负债表"
      sub="财务状况左右对照表 · 资产总额恒等于负债及权益总额"
    >
      <template #actions>
        <el-select
          v-model="periodId"
          class="period-select"
          placeholder="请选择会计期间"
          :loading="periodLoading"
          clearable
          @change="onPeriodChange"
        >
          <el-option v-for="p in periods" :key="p.id" :value="p.id" :label="periodLabel(p)" />
        </el-select>
        <button v-if="periodId" type="button" class="report-refresh" aria-label="重新查询资产负债表" :disabled="loading" @click="loadData">
          <el-icon><Refresh /></el-icon>
        </button>
        <el-button :icon="Download" @click="onExport" :loading="exporting">导出Excel</el-button>
        <el-button type="primary" :icon="Printer" :disabled="!hasData" @click="doPrint">打印</el-button>
      </template>
    </PageHeader>

    <SectionCard :padless="true" class="bs-card">
      <template #actions>
        <el-tag v-if="visibleCheck" :type="visibleCheck.balanced ? 'success' : 'danger'" effect="plain" class="check-pill">
          <el-icon :size="12"><CircleCheckFilled v-if="visibleCheck.balanced" /><WarningFilled v-else /></el-icon>
          {{ visibleCheck.balanced ? '试算平衡' : '借贷不平衡' }}
        </el-tag>
      </template>
      <template #title>
        <span>资产负债表</span>
        <span v-if="currentPeriod" class="bs-period">{{ currentPeriod.year }} 年 {{ currentPeriod.month }} 月</span>
      </template>

      <div v-if="error && hasData" class="report-error" role="alert">
        <span>{{ error }}</span>
        <el-button class="report-retry" size="small" :loading="loading || periodLoading" @click="retryLoad">重试</el-button>
      </div>
      <el-table v-loading="loading" :data="displayRows" class="bs-table">
        <el-table-column label="资产项目" min-width="220">
          <template #default="{ row }">
            <div
              v-if="row.l.rowName"
              :class="['bs-cell', { 'is-bold': row.l.bold }]"
              :style="{ paddingLeft: toNum(row.l.indent) * 20 + 'px' }"
            >
              {{ row.l.rowName }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="金额" align="right" min-width="130">
          <template #default="{ row }">
            <span v-if="row.l.rowName" class="num-cell">{{ fmtMoney(row.l.periodValue) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="负债及权益项目" min-width="220">
          <template #default="{ row }">
            <div
              v-if="row.r.rowName"
              :class="['bs-cell', { 'is-bold': row.r.bold }]"
              :style="{ paddingLeft: toNum(row.r.indent) * 20 + 'px' }"
            >
              {{ row.r.rowName }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="金额" align="right" min-width="130">
          <template #default="{ row }">
            <span v-if="row.r.rowName" class="num-cell">{{ fmtMoney(row.r.periodValue) }}</span>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState v-if="viewState === 'unselected'" title="请选择会计期间" description="选择需要查看的会计期间后再查询" />
          <EmptyState v-else-if="viewState === 'empty'" title="该期间暂无业务数据" description="当前期间没有可用于生成资产负债表的业务记录">
            <template #action>
              <div class="state-actions">
                <el-button class="report-entry" type="primary" @click="$router.push('/vouchers/new')">去录入凭证</el-button>
                <el-button class="report-retry" :loading="loading || periodLoading" @click="retryLoad">重新查询</el-button>
              </div>
            </template>
          </EmptyState>
          <EmptyState v-else-if="viewState === 'error'" :title="errorKind === 'permission' ? '暂无查看权限' : '资产负债表加载失败'" :description="error">
            <template #action>
              <el-button v-if="errorKind !== 'permission'" class="report-retry" type="primary" :loading="loading || periodLoading" @click="retryLoad">重试</el-button>
            </template>
          </EmptyState>
          <EmptyState v-else title="正在加载报表" description="正在读取当前期间的财务数据" />
        </template>
      </el-table>

      <el-alert
        v-if="visibleCheck"
        class="balance-alert"
        :type="visibleCheck.balanced ? 'success' : 'error'"
        :closable="false"
        show-icon
        :title="balanceTitle"
      />
    </SectionCard>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElLoading } from 'element-plus'
import { Printer, Notebook, CircleCheckFilled, WarningFilled, Download, Refresh } from '@element-plus/icons-vue'
import { exportExcel } from '@/utils/exporter'
import { periodList, reportBalanceSheet } from '@/api/modules'
import { fmtMoney, PERIOD_STATUS, printHtml, toNum } from '@/utils/format'
import { useAuthStore } from '@/stores/auth'
import PageHeader from '@/components/PageHeader.vue'
import SectionCard from '@/components/SectionCard.vue'
import EmptyState from '@/components/EmptyState.vue'

const auth = useAuthStore()
const vLoading = ElLoading.directive

const periods = ref<any[]>([])
const periodId = ref<number | null>(null)
const periodLoading = ref(false)
const exporting = ref(false)

async function onExport() {
  if (!periodId.value) {
    ElMessage.warning('请先选择会计期间')
    return
  }
  exporting.value = true
  try {
    await exportExcel({
      url: '/reports/balance-sheet',
      filename: '资产负债表',
      params: { periodId: periodId.value },
      loadingText: '资产负债表 Excel',
    })
  } finally {
    exporting.value = false
  }
}

const loading = ref(false)
const rows = ref<any[]>([])
const check = ref<any>(null)
const loadedPeriodId = ref<number | null>(null)
const error = ref('')
const errorKind = ref<'permission' | 'request' | ''>('')
let requestSeq = 0

const currentPeriod = computed(() => periods.value.find((p: any) => p.id === periodId.value) || null)
const hasLoadedPeriod = computed(() => loadedPeriodId.value !== null && loadedPeriodId.value === periodId.value)
const hasData = computed(() => hasLoadedPeriod.value && rows.value.length > 0)
const visibleCheck = computed(() => hasData.value ? check.value : null)
const viewState = computed<'loading' | 'unselected' | 'empty' | 'error' | 'ready'>(() => {
  // 错误优先:期间列表本身加载失败时必须保留可重试的错误态;
  // 用户主动清空期间由 loadData 负责清除 error,从而回到「请选择」。
  if (!periodId.value && !error.value) return periodLoading.value ? 'loading' : 'unselected'
  if (error.value) return 'error'
  if (loading.value || periodLoading.value || !hasLoadedPeriod.value) return 'loading'
  return hasData.value ? 'ready' : 'empty'
})

function periodLabel(p: any): string {
  return `${p.year}-${String(p.month).padStart(2, '0')}(${PERIOD_STATUS[p.status] ?? '未知状态'})`
}


/** 默认期间:最早未结账(开启中)期间;无开启期间则取最后一项 */
function pickDefaultPeriodId(list: any[]): number | null {
  if (!list.length) return null
  const open = list.filter((p: any) => p.status === 1)
  if (open.length) {
    return open.reduce((a: any, b: any) => (a.year * 12 + a.month <= b.year * 12 + b.month ? a : b)).id
  }
  return list[list.length - 1].id
}

async function loadPeriods() {
  periodLoading.value = true
  error.value = ''
  errorKind.value = ''
  try {
    const res: any = await periodList()
    periods.value = res?.list || []
    if (periods.value.length && !periodId.value) {
      periodId.value = pickDefaultPeriodId(periods.value)
    }
  } catch (reason) {
    setLoadError(reason)
  } finally {
    periodLoading.value = false
  }
}

async function loadData() {
  const seq = ++requestSeq
  if (!periodId.value) {
    // 没有期间时只收尾加载态;错误清理由用户显式清空动作负责,
    // 否则期间列表加载失败的错误会被这里的初始化调用抹掉,重试入口消失。
    loading.value = false
    return
  }
  const requestedId = periodId.value
  error.value = ''
  errorKind.value = ''
  loading.value = true
  try {
    const res: any = await reportBalanceSheet(requestedId)
    if (seq !== requestSeq) return
    rows.value = res?.rows || []
    check.value = res?.balanceCheck || null
    loadedPeriodId.value = requestedId
  } catch (reason) {
    if (seq !== requestSeq) return
    setLoadError(reason, requestedId)
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

function onPeriodChange(value: number | null | undefined) {
  if (value === null || value === undefined) {
    onPeriodClear()
    return
  }
  void loadData()
}

/** 用户主动清空期间:回到「请选择」并丢弃上一次查询结果 */
function onPeriodClear() {
  requestSeq += 1
  loading.value = false
  error.value = ''
  errorKind.value = ''
  rows.value = []
  check.value = null
  loadedPeriodId.value = null
}

async function retryLoad() {
  if (periodId.value) {
    await loadData()
    return
  }
  await loadPeriods()
  if (periodId.value && !error.value) await loadData()
}

function setLoadError(reason: unknown, requestedId?: number) {
  const payload = reason as { response?: { status?: number; data?: { code?: number } }; code?: number }
  const status = Number(payload?.response?.status || payload?.response?.data?.code || payload?.code || 0)
  errorKind.value = status === 403 ? 'permission' : 'request'
  if (status === 403) {
    error.value = '您没有查看资产负债表的权限，请联系账套管理员。'
    return
  }
  const retained = requestedId !== undefined && loadedPeriodId.value === requestedId && rows.value.length > 0
  error.value = retained
    ? '资产负债表刷新失败，已保留上次成功数据。请重试。'
    : '资产负债表加载失败，请检查网络后重试。'
}

function splitRows(): { left: any[]; right: any[] } {
  const idx = rows.value.findIndex((r: any) => r.rowKey === 'total_asset')
  if (idx >= 0) {
    return { left: rows.value.slice(0, idx + 1), right: rows.value.slice(idx + 1) }
  }
  return { left: rows.value.slice(), right: [] }
}

const leftRows = computed<any[]>(() => splitRows().left)
const rightRows = computed<any[]>(() => splitRows().right)

const mergedRows = computed(() => {
  const len = Math.max(leftRows.value.length, rightRows.value.length)
  const out: { l: any; r: any }[] = []
  for (let i = 0; i < len; i++) {
    out.push({ l: leftRows.value[i] || {}, r: rightRows.value[i] || {} })
  }
  return out
})
const displayRows = computed(() => hasLoadedPeriod.value ? mergedRows.value : [])

const balanceTitle = computed(() => {
  if (!visibleCheck.value) return ''
  const a = fmtMoney(visibleCheck.value.asset)
  const b = fmtMoney(visibleCheck.value.liabilityEquity)
  return visibleCheck.value.balanced
    ? `√ 试算平衡:资产总额 = 负债及权益总额 ${a}`
    : `借贷不平衡:资产总额 ${a},负债及权益总额 ${b}`
})

// ---------- 打印 ----------
function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c)
}

function nameCell(r: any): string {
  if (!r || !r.rowName) return '<td></td>'
  const pad = toNum(r.indent) * 20 + 8
  const nm = esc(r.rowName)
  const inner = r.bold ? `<b style="padding-left:${pad}px;display:inline-block">${nm}</b>` : `<span style="padding-left:${pad}px;display:inline-block">${nm}</span>`
  return `<td>${inner}</td>`
}

function amtCell(r: any): string {
  if (!r || !r.rowName) return '<td class="r"></td>'
  return `<td class="r">${esc(fmtMoney(r.periodValue))}</td>`
}

function doPrint() {
  const sub = `${auth.currentTenantName || '未指定账套'}　会计期间:${currentPeriod.value ? `${currentPeriod.value.year} 年 ${currentPeriod.value.month} 月` : '-'}`
  const len = Math.max(leftRows.value.length, rightRows.value.length)
  let trs = ''
  for (let i = 0; i < len; i++) {
    trs += `<tr>${nameCell(leftRows.value[i])}${amtCell(leftRows.value[i])}${nameCell(rightRows.value[i])}${amtCell(rightRows.value[i])}</tr>`
  }
  const foot = check.value
    ? check.value.balanced
      ? `<p class="ok">√ 试算平衡:资产总额 = 负债及权益总额 ${esc(fmtMoney(check.value.asset))}</p>`
      : `<p class="bad">× 借贷不平衡:资产总额 ${esc(fmtMoney(check.value.asset))},负债及权益总额 ${esc(fmtMoney(check.value.liabilityEquity))}</p>`
    : ''
  const html = `
<h1>资产负债表</h1>
<p class="sub">${esc(sub)}</p>
<table>
  <thead><tr><th style="width:34%">资产项目</th><th style="width:16%" class="r">金额</th><th style="width:34%">负债及权益项目</th><th style="width:16%" class="r">金额</th></tr></thead>
  <tbody>${trs}</tbody>
</table>
${foot}`
  printHtml('资产负债表', html)
}

onMounted(async () => {
  await loadPeriods()
  await loadData()
})
</script>

<style scoped>
.bs-page { display: flex; flex-direction: column; gap: 18px; }
.period-select { width: 240px; }
.report-refresh {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--fm-border);
  border-radius: var(--fm-radius-sm);
  background: var(--fm-bg-elevated);
  color: var(--fm-text-2);
  cursor: pointer;
}
.report-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 16px 24px 0;
  padding: 10px 12px;
  border: 1px solid var(--fm-danger);
  border-radius: var(--fm-radius-sm);
  background: var(--fm-danger-soft);
  color: var(--fm-danger-ink);
}
.state-actions { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }
.bs-period {
  margin-left: 12px;
  font-size: 12px;
  color: var(--fm-text-3);
  font-weight: 400;
  font-family: var(--fm-font-num);
  font-variant-numeric: tabular-nums;
}
.check-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 500;
}
.bs-cell { padding: 8px 0; line-height: 1.5; }
.bs-cell.is-bold { font-weight: 700; color: var(--fm-text-1); }
.balance-alert {
  margin: 16px 24px 24px;
  border-radius: var(--fm-radius-md);
  border: none;
  font-weight: 500;
}
.balance-alert.el-alert--success { background: var(--fm-success-soft); color: var(--fm-success-ink); }
.balance-alert.el-alert--error { background: var(--fm-danger-soft); color: var(--fm-danger-ink); }
.balance-alert :deep(.el-alert__title), .balance-alert :deep(.el-alert__icon) { color: inherit; }
</style>
