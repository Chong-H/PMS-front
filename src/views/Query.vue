<script setup lang="ts">
import { t } from '@/preferences'
import { computed, ref } from 'vue'
import { Search, SearchX } from '@lucide/vue'
import { NButton, NCard, NEmpty, NInput } from 'naive-ui'
import { RouterLink } from 'vue-router'
import Fuse from 'fuse.js'
import AccountList from '@/components/AccountList.vue'
import { useAccDtosStore } from '@/stores/accDtos'

const accounts = useAccDtosStore()
if (!accounts.accDtos.length) accounts.restoreCache()

const inputValue = ref('')
const submittedTerm = ref<string | null>(null)
const searchIndex = computed(() => new Fuse(accounts.accDtos, {
  keys: [
    { name: 'web', weight: 0.6 },
    { name: 'description', weight: 0.4 },
  ],
  threshold: 0.35,
  ignoreLocation: true,
}))

const results = computed(() => {
  const term = submittedTerm.value
  if (term === null) return []
  return term ? searchIndex.value.search(term).map(({ item }) => item) : accounts.accDtos
})

const emptyDescription = computed(() => {
  if (submittedTerm.value === null) return t('输入网站、应用名称或备注开始查询。', 'Search by website, app name, or notes.')
  if (!accounts.accDtos.length) return t('当前设备暂无可查询的账号。', 'No accounts available to search on this device.')
  return t('没有匹配的账号，试试其他关键词。', 'No matches. Try a different search.')
})

function submitQuery() {
  submittedTerm.value = inputValue.value.trim().toLowerCase()
}

function submitOnEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  submitQuery()
}
</script>

<template>
  <section class="workspace-page" :aria-label="t('查询账号', 'Search accounts')">
    <n-card class="content-card">
      <form class="query-form" @submit.prevent="submitQuery">
        <label for="account-query">{{ t('搜索关键词', 'Search term') }}</label>
        <div class="query-controls">
          <n-input
            v-model:value="inputValue"
            clearable
            round
            :input-props="{ id: 'account-query', enterkeyhint: 'search', spellcheck: false }"
            :placeholder="t('输入名称或备注', 'Enter a name or note')"
            @keydown.enter="submitOnEnter"
          >
            <template #prefix><Search :size="18" :stroke-width="1.8" aria-hidden="true" /></template>
          </n-input>
          <n-button type="primary" attr-type="submit">{{ t('查询', 'Search') }}</n-button>
        </div>
      </form>
    </n-card>

    <section class="query-results" aria-labelledby="query-results-title">
      <div class="results-heading">
        <h2 id="query-results-title">{{ t('查询结果', 'Search results') }}</h2>
        <span v-if="submittedTerm !== null" role="status">{{ t(results.length + ' 条结果', results.length + (results.length === 1 ? ' result' : ' results')) }}</span>
      </div>

      <AccountList v-if="results.length" :accounts="results" />
      <div v-else class="empty-panel">
        <n-empty :description="emptyDescription">
          <template #icon>
            <component :is="submittedTerm === null ? Search : SearchX" :size="34" :stroke-width="1.65" />
          </template>
          <template v-if="submittedTerm !== null && !accounts.accDtos.length" #extra>
            <RouterLink to="/Browse" custom v-slot="{ href, navigate }">
              <n-button tag="a" :href="href" secondary type="primary" @click="navigate">{{ t('前往浏览页刷新', 'Go to Browse to refresh') }}</n-button>
            </RouterLink>
          </template>
        </n-empty>
      </div>
    </section>
  </section>
</template>

<style scoped>
.query-form {
  display: grid;
  gap: 8px;
}

.query-form label {
  color: var(--pms-text);
  font-weight: 600;
}

.query-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(74px, auto);
  align-items: center;
  gap: 8px;
}

.query-controls :deep(.n-input__prefix) {
  margin-inline-end: 8px;
  color: var(--pms-muted);
}

.query-results {
  display: grid;
  gap: 9px;
  min-width: 0;
}

@media (max-width: 360px) {
  .query-controls {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
