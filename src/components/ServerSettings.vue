<script setup lang="ts">
import { Save } from '@lucide/vue'
import { NButton, NCard, NForm, NFormItem, NInput, useDialog, useMessage } from 'naive-ui'
import { ref } from 'vue'
import { t } from '@/preferences'
import { store } from '@/stores/storeAuth'

const urlStorageKey = 'PMS_API_BASE_URL'
const authStorageKey = 'PMS_BACKEND_AUTH_KEY'
const suggestedApiUrl = 'https://proxy.chonghe.dpdns.org/api/pms-bak'

const message = useMessage()
const dialog = useDialog()
const apiBaseUrl = ref(store.apiBaseUrl || (localStorage.getItem(urlStorageKey) ?? suggestedApiUrl))
const backendAuthKey = ref(store.backendAuthKey || localStorage.getItem(authStorageKey) || '')

function saveConnection(url: string, key: string) {
  const previousUrl = localStorage.getItem(urlStorageKey)
  const previousKey = localStorage.getItem(authStorageKey)
  // Clear the old key before changing the address it belongs to.
  localStorage.removeItem(authStorageKey)
  try {
    localStorage.setItem(urlStorageKey, url)
    localStorage.setItem(authStorageKey, key)
  } catch (error) {
    if (previousUrl === null) localStorage.removeItem(urlStorageKey)
    else localStorage.setItem(urlStorageKey, previousUrl)
    if (previousKey !== null) localStorage.setItem(authStorageKey, previousKey)
    throw error
  }
}

function handleSave() {
  const url = apiBaseUrl.value.trim().replace(/\/+$/, '')
  const key = backendAuthKey.value

  try {
    saveConnection(url, key)
    store.apiBaseUrl = url
    store.backendAuthKey = key
    apiBaseUrl.value = url
    message.success(t('服务器配置已保存', 'Server settings saved'))
  } catch {
    message.error(t('保存服务器配置失败，请重试', 'Could not save server settings. Try again.'))
  }
}

function confirmReset() {
  dialog.warning({
    title: t('重置服务器配置？', 'Reset server settings?'),
    content: t('将清除本机保存的服务器地址和鉴权密钥。', 'This removes the server address and authentication key saved on this device.'),
    positiveText: t('重置配置', 'Reset settings'),
    negativeText: t('取消', 'Cancel'),
    positiveButtonProps: { type: 'error' },
    onPositiveClick: () => {
      try {
        localStorage.removeItem(authStorageKey)
        localStorage.removeItem(urlStorageKey)
        store.apiBaseUrl = ''
        store.backendAuthKey = ''
        apiBaseUrl.value = suggestedApiUrl
        backendAuthKey.value = ''
        message.success(t('服务器配置已重置', 'Server settings reset'))
      } catch {
        message.error(t('重置服务器配置失败，请重试', 'Could not reset server settings. Try again.'))
        return false
      }
    },
  })
}
</script>

<template>
  <n-card class="content-card">
    <n-form class="server-form" label-placement="top" @submit.prevent="handleSave">
      <n-form-item :label="t('API 地址', 'API address')" :label-props="{ for: 'server-url' }" :show-feedback="false">
        <n-input
          v-model:value="apiBaseUrl"
          :input-props="{ id: 'server-url', inputmode: 'url', spellcheck: false, autocapitalize: 'none' }"
          :placeholder="t('输入后端 API 地址', 'Enter the backend API address')"
          clearable
        />
      </n-form-item>
      <n-form-item :label="t('后端鉴权密钥', 'Server authentication key')" :label-props="{ for: 'server-key' }" :show-feedback="false">
        <n-input
          v-model:value="backendAuthKey"
          type="password"
          show-password-on="click"
          :input-props="{ id: 'server-key', autocomplete: 'off' }"
          :placeholder="t('输入后端鉴权密钥', 'Enter the server authentication key')"
        />
      </n-form-item>
      <div class="section-actions">
        <n-button secondary @click="confirmReset">{{ t('重置配置', 'Reset settings') }}</n-button>
        <n-button type="primary" attr-type="submit">
          <template #icon><Save :size="17" aria-hidden="true" /></template>
          {{ t('保存配置', 'Save settings') }}
        </n-button>
      </div>
    </n-form>
  </n-card>
</template>

<style scoped>
.server-form {
  display: grid;
  gap: 14px;
}

.section-actions {
  margin-top: 8px;
}
</style>
