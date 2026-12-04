<script setup lang="ts">
import { t } from '@/preferences'
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, FolderOpen, RefreshCw } from '@lucide/vue'
import { NAlert, NButton, NCard, NEmpty, NSpin, useMessage } from 'naive-ui'
import { RouterLink } from 'vue-router'
import { getAllAccAPI } from '@/api'
import { dataMode } from '@/dataMode'
import AccountList from '@/components/AccountList.vue'
import { useAccDtosStore } from '@/stores/accDtos'

const PAGE_SIZE = 20
const message = useMessage()
const accounts = useAccDtosStore()
const hasLoaded = ref(accounts.accDtos.length > 0 || accounts.restoreCache())
const refreshing = ref(false)
const refreshFailed = ref(false)
const currentPage = ref(1)

const categories = computed(() => accounts.categories)
const categoriesExpanded = ref(false)
const categoryList = ref<HTMLElement>()
const categoryListId = `browse-categories-${useId()}`

async function toggleCategories() {
  categoriesExpanded.value = !categoriesExpanded.value
  if (categoriesExpanded.value) return
  await nextTick()
  // Keep the active category in view when returning to the single scrolling row.
  const list = categoryList.value
  const selected = list?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (list && selected) {
    list.scrollLeft = Math.max(0, selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2)
  }
}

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
    if (showSuccess) message.success(t('账号列表已刷新', 'Accounts refreshed'))
  } catch {
    if (request === latestRefresh) refreshFailed.value = true
  } finally {
    if (request === latestRefresh) refreshing.value = false
  }
}

onBeforeUnmount(() => { latestRefresh++ })
</script>

<template>
  <section class="workspace-page" :aria-label="t('浏览账号', 'Browse accounts')">
    <n-alert v-if="refreshFailed" type="error" :title="t('刷新失败', 'Refresh failed')">
      {{ dataMode === 'local' ? t('请检查当前 AES 密钥，以及设备存储是否可用。', 'Check the selected AES key and device storage, then try again.') : t('请检查服务器地址和连接后重试。', 'Check the server address and connection, then try again.') }}
    </n-alert>

    <n-card v-if="categories.length" class="content-card filter-card">
      <div class="filter-bar">
        <span class="filter-label">{{ t('分类', 'Category') }}</span>
        <div
          :id="categoryListId"
          ref="categoryList"
          class="category-options"
          :class="{ 'is-expanded': categoriesExpanded }"
          role="group"
          :aria-label="t('按分类筛选', 'Filter by category')"
        >
          <button type="button" class="filter-chip" :class="{ selected: selectedClassify === null }" :aria-pressed="selectedClassify === null" @click="selectCategory(null)">{{ t('全部', 'All') }}</button>
          <button
            v-for="category in categories"
            :key="category"
            type="button"
            class="filter-chip"
            :class="{ selected: selectedClassify === category }"
            :aria-pressed="selectedClassify === category"
            :title="category"
            @click="selectCategory(category)"
          ><span>{{ category }}</span></button>
        </div>
        <button
          type="button"
          class="filter-toggle"
          :class="{ 'is-expanded': categoriesExpanded }"
          :aria-expanded="categoriesExpanded"
          :aria-controls="categoryListId"
          :aria-label="categoriesExpanded ? t('收起分类', 'Collapse categories') : t('展开全部分类', 'Expand all categories')"
          :title="categoriesExpanded ? t('收起分类', 'Collapse categories') : t('展开全部分类', 'Expand all categories')"
          @click="toggleCategories"
        ><ChevronDown :size="18" aria-hidden="true" /></button>
      </div>
    </n-card>

    <section class="account-results" aria-labelledby="browse-results-title" :aria-busy="refreshing">
      <div class="results-heading">
        <div class="result-title">
          <h2 id="browse-results-title">{{ t('账号列表', 'Accounts') }}</h2>
          <span v-if="hasLoaded" role="status">{{ t(displayedAccounts.length + ' 条', displayedAccounts.length + (displayedAccounts.length === 1 ? ' account' : ' accounts')) }}</span>
        </div>
        <div class="results-actions">
          <n-button size="small" round secondary :loading="refreshing" @click="loadAccounts()">
            <template #icon><RefreshCw :size="16" /></template>
            {{ t('刷新账号', 'Refresh accounts') }}
          </n-button>
          <nav v-if="totalPages > 1" class="pagination-actions" :aria-label="t('账号列表分页', 'Account list pagination')">
            <n-button
              size="small"
              secondary
              :aria-label="t('上一页', 'Previous page')"
              :disabled="currentPage <= 1"
              @click="currentPage--"
            >
              <template #icon><ChevronLeft :size="16" /></template>
            </n-button>
            <span aria-live="polite">{{ t(`第 ${currentPage} / ${totalPages} 页`, `Page ${currentPage} of ${totalPages}`) }}</span>
            <n-button
              size="small"
              secondary
              :aria-label="t('下一页', 'Next page')"
              :disabled="currentPage >= totalPages"
              @click="currentPage++"
            >
              <template #icon><ChevronRight :size="16" /></template>
            </n-button>
          </nav>
        </div>
      </div>

      <AccountList v-if="pageAccounts.length" :accounts="pageAccounts" @changed="loadAccounts(false)" />
      <div v-else-if="refreshing" class="empty-panel">
        <n-spin size="small" :description="t('正在刷新账号列表', 'Refreshing accounts')" />
      </div>
      <div v-else class="empty-panel">
        <n-empty :description="!hasLoaded ? (dataMode === 'local' ? t('请先解锁本地账号库。', 'Unlock your local vault first.') : t('当前设备暂无账号缓存，点击刷新从服务器获取。', 'No accounts cached on this device. Refresh to load from the server.')) : t('此处暂无账号。', 'No accounts here yet.')">
          <template #icon><FolderOpen :size="34" :stroke-width="1.65" /></template>
          <template v-if="hasLoaded" #extra>
            <RouterLink to="/add-account" custom v-slot="{ href, navigate }">
              <n-button tag="a" :href="href" secondary type="primary" @click="navigate">{{ t('新增账号', 'Add account') }}</n-button>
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

.filter-bar {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.result-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}

.filter-label {
  display: flex;
  align-items: center;
  flex: none;
  min-height: 36px;
  margin-inline: 3px;
  color: var(--pms-muted);
  font-size: 13px;
  font-weight: 600;
}

.category-options {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.category-options::-webkit-scrollbar { display: none; }
.category-options.is-expanded { flex-wrap: wrap; overflow: visible; }

.filter-chip,
.filter-toggle {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 5px 12px;
  border: 0;
  border-radius: 18px;
  background: transparent;
  color: var(--pms-muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.filter-chip:hover,
.filter-toggle:hover { background: var(--pms-subtle); color: var(--pms-text); }
.filter-chip.selected { background: var(--pms-accent-soft); color: var(--pms-accent); font-weight: 600; }
.filter-toggle { width: 36px; padding: 0; }
.filter-toggle svg { transition: transform 160ms ease; }
.filter-toggle.is-expanded svg { transform: rotate(180deg); }
.category-options.is-expanded .filter-chip { max-width: 100%; }

.filter-chip span {
  min-width: 0;
  max-width: 22ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.category-options.is-expanded .filter-chip span {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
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

.results-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 12px; margin-left: auto; }
@media (pointer: coarse) { .filter-label, .filter-chip, .filter-toggle { min-height: 42px; } .filter-toggle { width: 42px; } }
@media (prefers-reduced-motion: reduce) { .filter-toggle svg { transition: none; } }
</style>
