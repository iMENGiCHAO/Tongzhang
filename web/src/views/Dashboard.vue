<template>
  <div class="dashboard" :aria-busy="loading">
    <!-- 英雄页头 -->
    <PageHeader
      hero
      :icon="Odometer"
      icon-tone="brand"
      :title="`您好,${auth.realName}`"
      :sub="`数据截至 ${summary?.asOf || '—'} · 资金与往来为实时口径,损益为最近已记账期间`"
    >
      <template #actions>
        <button type="button" class="dashboard-refresh" aria-label="刷新看板" :disabled="loading" @click="load">
          <el-icon :class="{ 'is-loading': loading }"><Refresh /></el-icon>
        </button>
        <el-button type="primary" :icon="Plus" @click="$router.push('/vouchers/new')">录入凭证</el-button>
      </template>
    </PageHeader>

    <div v-if="error" class="dashboard-error" role="alert">
      <span>{{ error }}</span>
      <el-button class="dashboard-retry" type="primary" plain :loading="loading" @click="load">重试</el-button>
    </div>

    <!-- 顶部统计卡 -->
    <div class="fm-stats-grid dashboard-kpis">
      <StatCard
        label="资金头寸"
        :value="summary ? fmtMoney(summary.cashPosition ?? 0) : '—'"
        :icon="Wallet"
        tone="brand"
        :loading="loading && !summary"
        sub="现金 + 银行存款实时余额"
      />
      <StatCard
        label="应收账款"
        :value="summary ? fmtMoney(summary.receivable?.outstanding ?? 0) : '—'"
        :icon="Money"
        tone="brand"
        :loading="loading && !summary"
        :sub="overdueSub"
      />
      <StatCard
        label="应付账款"
        :value="summary ? fmtMoney(summary.payable?.outstanding ?? 0) : '—'"
        :icon="Coin"
        tone="brand"
        :loading="loading && !summary"
        sub="供应商未结算金额"
      />
      <StatCard
        :label="`本期净利润(${summary?.asOf ?? '—'})`"
        :value="summary ? fmtMoney(summary.currentPeriod?.netProfit ?? 0) : '—'"
        :icon="DataAnalysis"
        tone="brand"
        :loading="loading && !summary"
        :sub="profitSub"
      />
    </div>

    <div class="dashboard-workspace">
      <SectionCard title="近 12 个月收支趋势" sub="单位:元" class="trend-panel">
        <div v-show="summary?.trend?.length" ref="trendRef" class="chart chart-lg trend-chart" />
        <EmptyState
          v-if="!loading && !error && !(summary?.trend?.length)"
          class="chart-empty"
          title="暂无趋势数据"
          description="录入凭证并审核后,这里会展示近 12 个月的收支曲线"
        />
      </SectionCard>
      <SectionCard title="待办事项" sub="实时待处理工作" class="todo-panel">
        <div class="todo-list">
          <button
            v-for="t in todoItems"
            :key="t.label"
            type="button"
            class="todo-line"
            :class="{ 'has-todo': t.count > 0 }"
            @click="goTodo(t.path)"
          >
            <span class="todo-label">
              <el-icon :size="12" class="todo-dot"><CircleCheckFilled v-if="t.count > 0" /><CirclePlus v-else /></el-icon>
              {{ t.label }}
            </span>
            <span class="todo-badge">{{ t.count }}</span>
          </button>
        </div>
      </SectionCard>
    </div>

    <SectionCard title="本期费用 TOP5 科目" sub="单位:元" class="secondary-expenses">
      <div v-show="summary?.topExpenses?.length" ref="topRef" class="chart chart-md top-expense-chart" />
      <EmptyState
        v-if="!loading && !error && !(summary?.topExpenses?.length)"
        class="chart-empty"
        title="暂无费用数据"
        description="本期尚无费用类凭证记录"
      />
    </SectionCard>

    <details class="quick-start-card" :open="helpOpen" @toggle="onHelpToggle">
      <summary>
        <span class="qs-icon"><el-icon :size="20"><Reading /></el-icon></span>
        <span class="qs-text">
          <span class="qs-title">使用指引</span>
          <span class="qs-desc">按角色查看建账、凭证、审核和报表操作步骤</span>
        </span>
      </summary>
      <div class="qs-content">
        <span>工作数据优先展示，指引可收起并记住您的选择。</span>
        <el-button type="primary" plain :icon="Reading" @click="$router.push('/help')">打开使用说明</el-button>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import * as echarts from '@/utils/echarts'
import type { EChartsInstance } from '@/utils/echarts'
import {
  Money, Wallet, Coin, Refresh, Plus, Odometer, Reading,
  DataAnalysis, CircleCheckFilled, CirclePlus,
} from '@element-plus/icons-vue'
import { dashboardSummary } from '@/api/modules'
import { fmtMoney } from '@/utils/format'
import { useAuthStore } from '@/stores/auth'
import StatCard from '@/components/StatCard.vue'
import SectionCard from '@/components/SectionCard.vue'
import PageHeader from '@/components/PageHeader.vue'
import EmptyState from '@/components/EmptyState.vue'

const router = useRouter()
const auth = useAuthStore()

interface TrendRow { month: string; revenue: number; expense: number; profit?: number }
interface ExpenseRow { name: string; amount: number }
interface DashboardData {
  asOf?: string
  cashPosition?: number
  receivable?: { outstanding?: number; overdue?: number }
  payable?: { outstanding?: number }
  currentPeriod?: { revenue?: number; netProfit?: number }
  trend?: TrendRow[]
  topExpenses?: ExpenseRow[]
  todos?: { pendingVouchers?: number; pendingClaims?: number }
}

const loading = ref(false)
const error = ref('')
const summary = ref<DashboardData | null>(null)
const HELP_KEY = 'fm_dashboard_help'
const helpOpen = ref(false)
try { helpOpen.value = localStorage.getItem(HELP_KEY) === '1' } catch { /* 默认收起 */ }

function onHelpToggle(event: Event) {
  helpOpen.value = (event.currentTarget as HTMLDetailsElement).open
  try { localStorage.setItem(HELP_KEY, helpOpen.value ? '1' : '0') } catch { /* 当前页面仍可使用 */ }
}

const trendRef = ref<HTMLDivElement>()
const topRef = ref<HTMLDivElement>()
let trendChart: EChartsInstance | null = null
let topChart: EChartsInstance | null = null

const isDark = ref(false)

const profit = computed(() => Number(summary.value?.currentPeriod?.netProfit ?? 0))
const profitSub = computed(() =>
  profit.value >= 0 ? '最近已记账期间净利润' : '本期亏损 · 最近已记账期间',
)

const overdueSub = computed(() => {
  const od = Number(summary.value?.receivable?.overdue ?? 0)
  if (od > 0) return `其中逾期 ¥ ${fmtMoney(od)} · 需催收`
  return '当前无逾期款项'
})

const todoItems = computed(() => [
  { label: '待审核凭证', count: Number(summary.value?.todos?.pendingVouchers ?? 0), path: '/vouchers' },
  {
    label: '待处理报销',
    count: Number(summary.value?.todos?.pendingClaims ?? 0),
    path: auth.hasPerm('expense:approve') ? '/expense/approve' : '/expense/mine',
  },
])

function goTodo(path: string) {
  router.push(path)
}

/* ==================== 主题感知 ==================== */
const chartTextColor = computed(() => (isDark.value ? '#94a3b8' : '#6b7280'))
const chartGridColor = computed(() => (isDark.value ? '#1f2940' : '#f1f5f9'))
const chartAxisColor = computed(() => (isDark.value ? '#334155' : '#e2e8f0'))
const tooltipBg = computed(() => (isDark.value ? '#1c2440' : '#ffffff'))
const tooltipBorder = computed(() => (isDark.value ? '#334155' : '#e2e8f0'))
const chartSurfaceColor = computed(() => (isDark.value ? '#131a2a' : '#ffffff'))

function renderTrend(trend: TrendRow[]) {
  if (!trendRef.value) return
  trendChart = trendChart || echarts.init(trendRef.value)
  const months = trend.map((t) => t.month)
  trendChart.setOption({
    color: ['#0d7f68', '#b45309'],
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: tooltipBg.value,
      borderColor: tooltipBorder.value,
      borderWidth: 1,
      textStyle: { color: chartTextColor.value, fontSize: 12 },
      padding: [10, 14],
      valueFormatter: (v: number) => `¥ ${fmtMoney(v)}`,
    },
    legend: {
      data: ['收入', '支出'],
      top: 0,
      right: 0,
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 6,
      textStyle: { color: chartTextColor.value },
    },
    grid: { left: 8, right: 16, top: 36, bottom: 0, containLabel: true },
    xAxis: {
      type: 'category',
      data: months,
      boundaryGap: false,
      axisLine: { lineStyle: { color: chartAxisColor.value } },
      axisTick: { show: false },
      axisLabel: { color: chartTextColor.value, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      axisLabel: {
        color: chartTextColor.value,
        fontSize: 11,
        formatter: (v: number) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(1)}万` : String(v)),
      },
      splitLine: { lineStyle: { color: chartGridColor.value, type: 'dashed' } },
    },
    series: [
      {
        name: '收入',
        type: 'line',
        smooth: true,
        symbolSize: 6,
        symbol: 'circle',
        lineStyle: { width: 2.5, color: '#0d7f68' },
        itemStyle: { color: '#0d7f68', borderColor: chartSurfaceColor.value, borderWidth: 2 },
        data: trend.map((t) => Number(t.revenue)),
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(14, 138, 114,0.28)' },
            { offset: 1, color: 'rgba(14, 138, 114,0.00)' },
          ]),
        },
      },
      {
        name: '支出',
        type: 'line',
        smooth: true,
        symbolSize: 6,
        symbol: 'circle',
        lineStyle: { width: 2.5, color: '#b45309' },
        itemStyle: { color: '#b45309', borderColor: chartSurfaceColor.value, borderWidth: 2 },
        data: trend.map((t) => Number(t.expense)),
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(245,158,11,0.22)' },
            { offset: 1, color: 'rgba(245,158,11,0.00)' },
          ]),
        },
      },
    ],
  }, true)
}

function renderTop(topExpenses: ExpenseRow[]) {
  if (!topRef.value) return
  topChart = topChart || echarts.init(topRef.value)
  const rows = [...(topExpenses || [])].reverse()
  topChart.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: tooltipBg.value,
      borderColor: tooltipBorder.value,
      borderWidth: 1,
      textStyle: { color: chartTextColor.value, fontSize: 12 },
      padding: [10, 14],
      valueFormatter: (v: number) => `¥ ${fmtMoney(v)}`,
    },
    grid: { left: 8, right: 36, top: 10, bottom: 0, containLabel: true },
    xAxis: {
      type: 'value',
      axisLabel: {
        color: chartTextColor.value,
        fontSize: 11,
        formatter: (v: number) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(1)}万` : String(v)),
      },
      splitLine: { lineStyle: { color: chartGridColor.value, type: 'dashed' } },
    },
    yAxis: {
      type: 'category',
      data: rows.map((r) => r.name),
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: { color: chartTextColor.value, fontSize: 12 },
    },
    series: [
      {
        name: '费用金额',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: {
          borderRadius: [0, 8, 8, 0],
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: '#6ee7bb' },
            { offset: 1, color: '#0d7f68' },
          ]),
        },
        label: {
          show: true,
          position: 'right',
          formatter: (p: { value: number }) => fmtMoney(p.value),
          fontSize: 11,
          color: chartTextColor.value,
        },
        data: rows.map((r) => Number(r.amount)),
      },
    ],
  }, true)
}

function onResize() {
  trendChart?.resize()
  topChart?.resize()
}

function renderCharts() {
  if (!summary.value) return
  renderTrend(summary.value.trend || [])
  renderTop(summary.value.topExpenses || [])
  onResize()
}

function onThemeChange(event: Event) {
  isDark.value = !!(event as CustomEvent<{ dark: boolean }>).detail?.dark
  renderCharts()
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await dashboardSummary() as DashboardData
    summary.value = data
    await nextTick()
    renderCharts()
  } catch {
    error.value = summary.value
      ? '看板刷新失败，已保留上次成功数据。请检查网络后重试。'
      : '看板数据加载失败，请检查网络后重试。'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  isDark.value = document.documentElement.classList.contains('dark')
  window.addEventListener('fm:theme-changed', onThemeChange)
  window.addEventListener('resize', onResize)
  load()
})
onBeforeUnmount(() => {
  window.removeEventListener('fm:theme-changed', onThemeChange)
  window.removeEventListener('resize', onResize)
  trendChart?.dispose()
  topChart?.dispose()
})
</script>

<style scoped>
.dashboard {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.dashboard .dashboard-refresh {
  flex: 0 0 32px;
  width: 32px;
  min-width: 32px;
  height: 32px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--fm-border);
  border-radius: 50%;
  background: var(--fm-bg-elevated);
  color: var(--fm-text-2);
  cursor: pointer;
}
.dashboard-refresh:disabled { opacity: 0.55; cursor: wait; }
.dashboard-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px;
  border: 1px solid var(--fm-danger);
  border-radius: var(--fm-radius-sm);
  background: var(--fm-danger-soft);
  color: var(--fm-danger-ink);
}
.dashboard-workspace {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
  gap: 20px;
}
.trend-panel, .todo-panel, .secondary-expenses { min-width: 0; }
.todo-panel .todo-list { margin-top: 0; }
.todo-line { width: 100%; font: inherit; text-align: left; }
.chart-md { height: 260px; }

.quick-start-card {
  display: block;
  padding: 0;
  background: var(--fm-bg-elevated);
  border: 1px solid var(--fm-border-soft);
  border-radius: 12px;
  transition: all 0.2s;
}
.quick-start-card:hover {
  border-color: var(--fm-border-strong);
  box-shadow: var(--fm-shadow-xs);
}
.quick-start-card summary {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  cursor: pointer;
  list-style: none;
}
.quick-start-card summary::-webkit-details-marker { display: none; }
.quick-start-card summary::after {
  content: '展开';
  margin-left: auto;
  color: var(--fm-brand-600);
  font-size: 12px;
}
.quick-start-card[open] summary::after { content: '收起'; }
.qs-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 16px 16px 64px;
  color: var(--fm-text-2);
  font-size: 13px;
}
.qs-icon {
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--fm-brand-50);
  color: var(--fm-brand-600);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: none;
}
.qs-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.qs-title { font-weight: 600; color: var(--fm-text-1); margin-bottom: 2px; }
.qs-desc { font-size: 13px; color: var(--fm-text-2); }

/* 待办卡(独立的样式,与其他统计卡协调) */
.stat-todo {
  display: flex;
  flex-direction: column;
  padding: 20px 22px 22px;
}
.stat-todo .stat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.stat-todo .stat-icon {
  width: 40px;
  height: 40px;
  border-radius: var(--fm-radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--tone-bg);
  color: var(--tone-color);
  box-shadow: 0 2px 8px -2px var(--tone-glow);
}
.todo-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--tone-color);
  background: var(--tone-bg);
  padding: 2px 8px;
  border-radius: var(--fm-radius-pill);
}
.stat-todo .stat-label {
  font-size: 13px;
  color: var(--fm-text-2);
  font-weight: 500;
  letter-spacing: 0.01em;
}
.todo-list {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.todo-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-radius: var(--fm-radius-sm);
  cursor: pointer;
  font-size: 13px;
  color: var(--fm-text-1);
  background: var(--fm-bg-muted);
  border: 1px solid transparent;
  transition: all var(--fm-dur-base) var(--fm-ease);
}
.todo-line:hover {
  border-color: var(--fm-border-soft);
  background: var(--fm-bg-elevated);
  transform: translateX(2px);
  box-shadow: var(--fm-shadow-xs);
}
.todo-line.has-todo {
  background: var(--fm-bg-elevated);
  border-color: var(--fm-border-strong);
}
.todo-label { display: inline-flex; align-items: center; gap: 8px; }
.todo-dot { color: var(--fm-text-3); }
.todo-line.has-todo .todo-dot { color: var(--fm-brand-600); }
.todo-badge {
  min-width: 26px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--fm-radius-pill);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  background: var(--fm-bg-elevated);
  color: var(--fm-text-3);
  border: 1px solid var(--fm-border-soft);
}
.todo-line.has-todo .todo-badge {
  background: var(--fm-brand-600);
  color: #fff;
  border-color: transparent;
  box-shadow: none;
}

/* tone 调色板 */
.tone-brand   { --tone-color: var(--fm-brand-600);  --tone-bg: rgba(14, 138, 114,0.10);  --tone-border: rgba(14, 138, 114,0.30);  --tone-glow: rgba(14, 138, 114,0.25); }
.tone-warning { --tone-color: var(--fm-warning-ink); --tone-bg: var(--fm-warning-soft);  --tone-border: rgba(245,158,11,0.30);  --tone-glow: rgba(245,158,11,0.25); }
.tone-success { --tone-color: var(--fm-success-ink); --tone-bg: var(--fm-success-soft);  --tone-border: rgba(16,185,129,0.30);  --tone-glow: rgba(16,185,129,0.25); }
.tone-danger  { --tone-color: var(--fm-danger-ink);  --tone-bg: var(--fm-danger-soft);   --tone-border: rgba(239,68,68,0.30);   --tone-glow: rgba(239,68,68,0.25); }
html.dark .tone-brand   { --tone-color: var(--fm-brand-300); }
html.dark .tone-warning { --tone-color: #fbbf24; }
html.dark .tone-success { --tone-color: #34d399; }
html.dark .tone-danger  { --tone-color: #f87171; }

/* 图表区 */
.chart { width: 100%; }
.chart-lg { height: 340px; }
@media (max-width: 1023px) { .chart-lg { height: 280px; } }
@media (max-width: 1023px) {
  .dashboard-workspace { grid-template-columns: 1fr; }
  .qs-content { padding-left: 16px; }
}
@media (max-width: 639px) {
  .dashboard-error, .qs-content { align-items: flex-start; flex-direction: column; }
  .qs-icon { width: 36px; height: 36px; }
}
</style>
