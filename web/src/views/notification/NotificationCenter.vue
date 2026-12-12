<template>
  <div class="notification-page">
    <PageHeader :icon="Bell" icon-tone="brand" title="通知与补件" sub="待办、催办与补件记录,按账套与权限隔离">
      <template #actions>
        <el-radio-group v-model="filter" size="small" @change="load">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="unread">未读</el-radio-button>
        </el-radio-group>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </template>
    </PageHeader>
    <SectionCard padless>
      <div v-loading="loading" class="notification-list">
        <article
          v-for="item in items"
          :key="item.id"
          class="notification-item"
          :class="{ unread: !item.readAt }"
        >
          <div class="ni-main">
            <div class="ni-head">
              <span class="ni-dot" aria-hidden="true" />
              <span class="ni-title">{{ item.title }}</span>
              <span class="ni-time num-mono">{{ formatTime(item.createdAt) }}</span>
            </div>
            <p class="ni-body">{{ item.body }}</p>
            <div v-if="item.dueAt" class="ni-due">截止:{{ formatTime(item.dueAt) }}</div>
          </div>
          <div class="ni-actions">
            <el-button v-if="item.deepLink" size="small" @click="open(item)">查看详情</el-button>
            <el-button v-if="!item.readAt" size="small" type="primary" @click="markRead(item)">标为已读</el-button>
            <el-tag v-else size="small" type="info" effect="plain">已读</el-tag>
          </div>
        </article>
        <EmptyState v-if="!loading && !items.length" title="暂无通知" description="有新的待办或补件事项时会显示在这里" />
      </div>
    </SectionCard>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { ElMessage } from 'element-plus'
import { Bell, Refresh } from '@element-plus/icons-vue'
import { notificationList, notificationMarkRead } from '@/api/modules'
import PageHeader from '@/components/PageHeader.vue'
import SectionCard from '@/components/SectionCard.vue'
import EmptyState from '@/components/EmptyState.vue'

const router = useRouter()
const auth = useAuthStore()
const items = ref<any[]>([])
const loading = ref(false)
const filter = ref<'all' | 'unread'>('all')

function formatTime(value: string | null | undefined): string {
  if (!value) return '-'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('zh-CN', { hour12: false })
}

async function load() {
  loading.value = true
  try {
    items.value = await notificationList(filter.value === 'unread')
  } catch { /* 拦截器已提示 */ } finally { loading.value = false }
}

async function markRead(item: any) {
  try {
    await notificationMarkRead(item.id)
    item.readAt = new Date().toISOString()
    window.dispatchEvent(new CustomEvent('fm:notifications-changed'))
  } catch { /* 拦截器已提示 */ }
}

async function open(item: any) {
  if (!item.deepLink || !item.deepLink.startsWith('/') || item.deepLink.startsWith('//')) {
    ElMessage.warning('该通知没有可打开的页面'); return
  }
  // 先判目标路由权限:无权限时既不跳转也不把通知标已读,避免丢失待办线索。
  const route = router.resolve(item.deepLink)
  const need = (route.meta?.perm as string[] | undefined) || []
  if (need.length && !need.some((p) => auth.hasPerm([p]))) {
    ElMessage.warning('您没有查看该单据的权限'); return
  }
  if (!item.readAt) await markRead(item)
  try { await router.push(item.deepLink) } catch { ElMessage.warning('无法打开该通知的目标页面') }
}

onMounted(load)
</script>

<style scoped>
.notification-page { display: flex; flex-direction: column; gap: 18px; }
.notification-list { display: flex; flex-direction: column; }
.notification-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 16px 20px; border-bottom: 1px solid var(--fm-border-soft); }
.notification-item:last-child { border-bottom: 0; }
.notification-item.unread { background: var(--fm-brand-50); }
.ni-main { min-width: 0; flex: 1; }
.ni-head { display: flex; align-items: center; gap: 8px; }
.ni-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: transparent; }
.unread .ni-dot { background: var(--fm-brand-500); }
.ni-title { font-weight: 600; color: var(--fm-text-1); }
.ni-time { margin-left: auto; font-size: 12px; color: var(--fm-text-3); }
.ni-body { margin: 6px 0 0; color: var(--fm-text-2); line-height: 1.6; overflow-wrap: anywhere; }
.ni-due { margin-top: 6px; font-size: 12px; color: var(--fm-warning-ink); }
.ni-actions { display: flex; align-items: center; gap: 8px; flex: none; }
@media (max-width: 767px) {
  .notification-item { flex-direction: column; gap: 12px; padding: 14px; }
  .ni-actions { width: 100%; justify-content: flex-end; }
}
</style>
