import { defineStore } from 'pinia'
import { loadAccountsFromCache, saveAccountsToCache } from '@/api'
import type { AccountDto } from '@/pojo/AccountDto'
import { computed, ref, watch } from 'vue'
import { dataSourceRevision } from '@/dataMode'

export const useAccDtosStore = defineStore('accDtos', () => {
  const accDtos = ref<AccountDto[]>([])
  const categories = computed(() => [...new Set(accDtos.value
    .map(account => account.classify)
    .filter((name): name is string => Boolean(name?.trim())))].sort())

  // Switching sources or locking the vault must immediately discard visible data.
  watch(dataSourceRevision, () => { accDtos.value = [] }, { flush: 'sync' })

  function restoreCache() {
    const cached = loadAccountsFromCache()
    if (!Array.isArray(cached)) return false
    accDtos.value = cached
    return true
  }
  function replaceAccounts(accounts: AccountDto[]) {
    saveAccountsToCache(accounts)
    accDtos.value = accounts
  }
  function updateAccount(account: AccountDto) {
    replaceAccounts(accDtos.value.map(current => current.id === account.id ? account : current))
  }
  function removeAccount(id: number) {
    replaceAccounts(accDtos.value.filter(account => account.id !== id))
  }
  return { accDtos, categories, restoreCache, replaceAccounts, updateAccount, removeAccount }
})
