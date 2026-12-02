import { defineStore } from 'pinia'
import { loadAccountsFromCache, saveAccountsToCache } from '@/api'
import type { AccountDto } from '@/pojo/AccountDto'

export const useAccDtosStore = defineStore('accDtos', {
  state: () => ({
    accDtos: [] as AccountDto[],
  }),
  getters: {
    categories(state): string[] {
      const names = new Set<string>()
      for (const account of state.accDtos) {
        if (account.classify?.trim()) names.add(account.classify)
      }
      return [...names].sort()
    },
  },
  actions: {
    restoreCache() {
      const cached = loadAccountsFromCache()
      if (!Array.isArray(cached)) return false
      this.accDtos = cached
      return true
    },
    replaceAccounts(accounts: AccountDto[]) {
      this.accDtos = accounts
      saveAccountsToCache(accounts)
    },
    updateAccount(account: AccountDto) {
      this.replaceAccounts(this.accDtos.map((current) => current.id === account.id ? account : current))
    },
    removeAccount(id: number) {
      this.replaceAccounts(this.accDtos.filter((account) => account.id !== id))
    },
  },
})
