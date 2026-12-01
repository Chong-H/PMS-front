<script setup lang="ts">
import type { AccountDto } from '@/pojo/AccountDto'
import AccountDisplay from './AccountDisplay.vue'

defineProps<{ accounts: AccountDto[] }>()
const emit = defineEmits<{ changed: [] }>()
</script>

<template>
  <div class="account-list">
    <AccountDisplay
      v-for="(account, index) in accounts"
      :key="account.id ?? 'account-' + index"
      :account="account"
      @changed="emit('changed')"
    />
  </div>
</template>

<style scoped>
.account-list {
  border: 1px solid var(--pms-line);
  border-radius: 22px;
  background: var(--pms-surface);
}

.account-list > :deep(article + article) {
  border-top: 1px solid var(--pms-line);
}
</style>
