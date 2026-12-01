<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, FolderOpen, RefreshCw } from '@lucide/vue'
import { NAlert, NButton, NCard, NEmpty, NSpin, useMessage } from 'naive-ui'
import { RouterLink } from 'vue-router'
import { getAllAccAPI } from '@/api'
import AccountList from '@/components/AccountList.vue'
import PageHeader from '@/components/PageHeader.vue'
import { useAccDtosStore } from '@/stores/accDtos'

const PAGE_SIZE = 20
const message = useMessage()
const accounts = useAccDtosStore()
const hasLoaded = ref(accounts.accDtos.length > 0 || accounts.restoreCache())
const refreshing = ref(false)
const refreshFailed = ref(false)
const currentPage = ref(1)

const categories = computed(() => {
  const names = new Set<string>()
  for (const account of accounts.accDtos) {
    if (account.classify) names.add(account.classify)
  }
  return [...names].sort()
})

const selectedClassify = ref<string | null>(categories.value[0] ?? null)
const displayedAccounts = computed(() => {
  const category = selectedClassify.value
  return category === null
    ? accounts.accDtos
    : accounts.accDtos.filter((account) => account.classify === category)
})
const totalPages = computed(() => Math.max(1, Math.ceil(displayedAccounts.value.length / PAGE_SIZE)))
const pageAccounts = computed(() => {
  const start = (currentPage.value - 1) * PAGE_SIZE
  return displayedAccounts.value.slice(start, start + PAGE_SIZE)
})

watch(totalPages, (pages) => {
  currentPage.value = Math.min(currentPage.value, pages)
})

function selectCategory(category: string | null) {
  selectedClassify.value = selectedClassify.value === category ? null : category
  currentPage.value = 1
}

watch(categories, (names) => {
  if (selectedClassify.value !== null && !names.includes(selectedClassify.value)) {
    selectCategory(names[0] ?? null)
  }
})

let latestRefresh = 0

async function loadAccounts(showSuccess = true) {
  const request = ++latestRefresh
  refreshing.value = true
  refreshFailed.value = false
  try {
    const freshAccounts = await getAllAccAPI()
    if (request !== latestRefresh) return
    accounts.replaceAccounts(freshAccounts)
    hasLoaded.value = true
    if (showSuccess) message.success('账号列表已刷新')
  } catch {
    if (request === latestRefresh) refreshFailed.value = true
  } finally {
    if (request === latestRefresh) refreshing.value = false
  }
}

onBeforeUnmount(() => { latestRefresh++ })
</script>

<template>
  <section class="workspace-page">
    <PageHeader title="浏览账号" description="按分类查看和管理已保存的账号。">
      <template #actions>
        <n-button type="primary" :loading="refreshing" @click="loadAccounts()">
          <template #icon><RefreshCw :size="16" /></template>
          刷新账号
        </n-button>
      </template>
    </PageHeader>

    <n-alert v-if="refreshFailed" type="error" title="刷新失败">
      请检查服务器地址和连接后重试。
    </n-alert>

    <n-card v-if="categories.length" class="content-card filter-card">
      <div class="filter-bar" role="group" aria-label="按分类筛选">
        <span class="filter-label">分类</span>
        <n-button
          size="small"
          :secondary="selectedClassify === null"
          :quaternary="selectedClassify !== null"
          :type="selectedClassify === null ? 'primary' : 'default'"
          :aria-pressed="selectedClassify === null"
          @click="selectCategory(null)"
        >全部</n-button>
        <n-button
          v-for="category in categories"
          :key="category"
          size="small"
          :secondary="selectedClassify === category"
          :quaternary="selectedClassify !== category"
          :type="selectedClassify === category ? 'primary' : 'default'"
          :aria-pressed="selectedClassify === category"
          :title="category"
          class="filter-chip"
          @click="selectCategory(category)"
        ><span>{{ category }}</span></n-button>
      </div>
    </n-card>

    <section class="account-results" aria-labelledby="browse-results-title" :aria-busy="refreshing">
      <div class="results-heading">
        <div class="result-title">
          <h2 id="browse-results-title">账号列表</h2>
          <span v-if="hasLoaded" role="status">{{ displayedAccounts.length }} 条</span>
        </div>
        <nav v-if="totalPages > 1" class="pagination-actions" aria-label="账号列表分页">
          <n-button
            size="small"
            secondary
            aria-label="上一页"
            :disabled="currentPage <= 1"
            @click="currentPage--"
          >
            <template #icon><ChevronLeft :size="16" /></template>
          </n-button>
          <span aria-live="polite">第 {{ currentPage }} / {{ totalPages }} 页</span>
          <n-button
            size="small"
            secondary
            aria-label="下一页"
            :disabled="currentPage >= totalPages"
            @click="currentPage++"
          >
            <template #icon><ChevronRight :size="16" /></template>
          </n-button>
        </nav>
      </div>

      <AccountList v-if="pageAccounts.length" :accounts="pageAccounts" @changed="loadAccounts(false)" />
      <div v-else-if="refreshing" class="empty-panel">
        <n-spin size="small" description="正在刷新账号列表" />
      </div>
      <div v-else class="empty-panel">
        <n-empty :description="!hasLoaded ? '当前设备暂无账号缓存，点击刷新从服务器获取。' : '此处暂无账号。'">
          <template #icon><FolderOpen :size="34" :stroke-width="1.65" /></template>
          <template v-if="hasLoaded" #extra>
            <RouterLink to="/add-account" custom v-slot="{ href, navigate }">
              <n-button tag="a" :href="href" secondary type="primary" @click="navigate">新增账号</n-button>
            </RouterLink>
          </template>
        </n-empty>
      </div>
    </section>
  </section>
</template>

<style scoped>
.filter-card :deep(.n-card__content) {
  padding: 10px 13px;
}

.filter-bar,
.result-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}

.filter-label {
  margin-inline: 3px;
  color: var(--pms-muted);
  font-size: 13px;
  font-weight: 600;
}

.filter-chip {
  max-width: 100%;
}

.filter-chip :deep(.n-button__content) {
  min-width: 0;
}

.filter-chip span {
  max-width: 20ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-results {
  display: grid;
  gap: 9px;
  min-width: 0;
}

.result-title {
  column-gap: 12px;
  font-size: 13px;
}

.pagination-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  white-space: nowrap;
}
</style>
