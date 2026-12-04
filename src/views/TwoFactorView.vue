<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Copy, RefreshCw, ShieldCheck } from '@lucide/vue'
import { NAlert, NButton, NEmpty, NSpin } from 'naive-ui'
import { getAllAccAPI } from '@/api'
import { getAccountCode, isTwoFactorAccount, useCodeClock } from '@/lib/accountCodes'
import { useCopyValue } from '@/lib/copyValue'
import { t } from '@/preferences'
import type { AccountDto } from '@/pojo/AccountDto'
import { useAccDtosStore } from '@/stores/accDtos'
import { accountEncryptionKey, canReadAccounts, dataMode } from '@/dataMode'

const accounts = useAccDtosStore()
const hasCache = ref(accounts.accDtos.length > 0 || accounts.restoreCache())
const loading = ref(false)
const failed = ref(false)
const entries = computed(() => accounts.accDtos.filter(isTwoFactorAccount))
const { windowStart, secondsLeft } = useCodeClock(() => entries.value.length > 0)
const rows = computed(() => entries.value.map(account => ({
  account,
  code: getAccountCode(account, accountEncryptionKey.value, windowStart.value),
})))
const emptyDescription = computed(() => {
  if (dataMode.value === 'local' && !canReadAccounts.value) return t(
    '正在使用当前 AES 密钥读取本地账号。',
    'Reading local accounts with the selected AES key.',
  )
  if (hasCache.value) return t(
    '暂无 2FA 账号。可在账号库中将验证码条目的分类设为 2FA。',
    'No 2FA accounts. Set the category of an authenticator entry to 2FA in your vault.',
  )
  if (canReadAccounts.value) return t(
    '本机暂无账号缓存。请刷新以获取验证码。',
    'No accounts cached on this device. Refresh to load codes.',
  )
  return t(
    '本机暂无账号缓存。请先在设置中配置服务器。',
    'No accounts cached on this device. Set up a server in Settings first.',
  )
})
const copyValue = useCopyValue()
let mounted = true

async function refresh() {
  if (loading.value || !canReadAccounts.value) return
  loading.value = true
  failed.value = false
  try {
    const fresh = await getAllAccAPI()
    if (mounted) {
      accounts.replaceAccounts(fresh)
      hasCache.value = true
    }
  } catch {
    if (mounted) failed.value = true
  } finally {
    if (mounted) loading.value = false
  }
}

function copyCode(account: AccountDto) {
  const code = getAccountCode(account, accountEncryptionKey.value)
  if (code) void copyValue(code, t('验证码', 'code'))
}

onMounted(() => { if (!hasCache.value) void refresh() })
onBeforeUnmount(() => { mounted = false })
</script>

<template>
  <section class="workspace-page codes-page" :aria-label="t('双重验证码', 'Verification codes')">
    <header class="codes-toolbar">
      <n-button size="small" round secondary :disabled="!canReadAccounts" :loading="loading" @click="refresh">
        <template #icon><RefreshCw :size="16" /></template>
        {{ t('刷新', 'Refresh') }}
      </n-button>
    </header>
    <n-alert v-if="failed" type="warning">
      {{ dataMode === 'local' ? t('读取失败，请重新解锁本地账号库。', 'Could not read the local vault. Unlock it again.') : t('刷新失败，请检查服务器连接后重试。', 'Refresh failed. Check your server connection and try again.') }}
    </n-alert>
    <n-alert v-if="rows.length && !accountEncryptionKey" type="info">
      {{ dataMode === 'local' ? t('请先解锁本地账号库以生成验证码。', 'Unlock the local vault to generate codes.') : t('请在设置中选择 AES 密钥以生成验证码。', 'Select an AES key in Settings to generate codes.') }}
    </n-alert>
    <ul v-if="rows.length" class="codes-list">
      <li v-for="({ account, code }, index) in rows" :key="account.id ?? index" class="code-row">
        <div class="code-details">
          <h2>{{ account.web || t('未命名账号', 'Unnamed account') }}</h2>
          <div v-if="code" class="code-value">
            <span class="digits">{{ code.slice(0, 3) }} {{ code.slice(3) }}</span>
            <span class="remaining" :class="{ soon: secondsLeft <= 5 }">
              {{ t(`剩余 ${secondsLeft} 秒`, `${secondsLeft}s left`) }}
            </span>
          </div>
          <span v-else class="remaining">{{ accountEncryptionKey ? t('密钥无效或无法解密', 'Invalid or unreadable secret') : '—' }}</span>
        </div>
        <n-button secondary round :disabled="!code" @click="copyCode(account)">
          <template #icon><Copy :size="16" aria-hidden="true" /></template>
          {{ t('复制', 'Copy') }}
        </n-button>
      </li>
    </ul>
    <div v-else class="empty-panel" :aria-busy="loading">
      <n-spin v-if="loading" :description="t('正在加载验证码', 'Loading codes')" />
      <n-empty v-else :description="emptyDescription">
        <template #icon><ShieldCheck :size="34" :stroke-width="1.65" /></template>
      </n-empty>
    </div>
  </section>
</template>

<style scoped>
.codes-page { gap: 12px; }
.codes-toolbar { display: flex; align-items: center; justify-content: flex-end; }
.codes-list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--pms-line);
  border-radius: 22px;
  background: var(--pms-surface);
}
.code-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px; }
.code-row + .code-row { border-top: 1px solid var(--pms-line); }
.code-details { min-width: 0; }
.code-details h2 { margin: 0 0 5px; overflow-wrap: anywhere; font-size: 15px; }
.code-value { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
.digits { font-size: clamp(22px, 4vw, 28px); font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: .045em; }
.remaining { color: var(--pms-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.remaining.soon { color: var(--pms-danger); }
</style>
