<script setup lang="ts">
import { Dices, Eye, EyeOff, Plus, Save, Trash2 } from '@lucide/vue'
import { NButton, NCard, NInput, NRadio, NRadioGroup, useDialog, useMessage } from 'naive-ui'
import { ref, watch } from 'vue'
import { t } from '@/preferences'
import { store } from '@/stores/storeAuth'
import { remoteRotationBlocksWrites } from '@/lib/rotationGuard'
import KeyRotationSettings from './KeyRotationSettings.vue'

const keysStorageKey = 'PMS_AESKEY_LIST'
const selectedStorageKey = 'PMS_AESKEY_SELECTED'

const message = useMessage()
const dialog = useDialog()
const showKeys = ref(false)
let persistedKeys = readKeys()
const keys = ref([...persistedKeys])
const selectedIndex = ref(readSelectedIndex())
const newKey = ref('')

function refreshKeys() {
  const removed = new Set(persistedKeys.filter(key => !keys.value.includes(key)))
  const added = keys.value.filter(key => !persistedKeys.includes(key))
  const selected = keys.value[selectedIndex.value]
  persistedKeys = readKeys()
  keys.value = [...persistedKeys.filter(key => !removed.has(key)), ...added.filter(key => !persistedKeys.includes(key))]
  selectedIndex.value = keys.value.indexOf(selected ?? persistedKeys[readSelectedIndex()] ?? '')
}
watch(() => store.aesKeyList, refreshKeys)
watch(() => store.aeskey, key => { selectedIndex.value = key ? keys.value.indexOf(key) : -1 })

function readKeys() {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keysStorageKey) ?? '[]')
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string')
      : []
  } catch {
    return []
  }
}

function readSelectedIndex() {
  const selected = Number.parseInt(localStorage.getItem(selectedStorageKey) ?? '0', 10)
  if (selected >= 0 && selected < persistedKeys.length) return selected
  return persistedKeys.length ? 0 : -1
}

function maskKey(key: string) {
  return '••••••••' + (key.length > 4 ? key.slice(-4) : '')
}

function addKeyOnEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  addKey()
}

function addKey() {
  if (remoteRotationBlocksWrites.value) return
  const key = newKey.value.trim()
  if (!key) return
  if (keys.value.includes(key)) {
    message.warning(t('该密钥已存在', 'This key already exists'))
    return
  }

  keys.value.push(key)
  newKey.value = ''
  if (selectedIndex.value < 0) selectedIndex.value = 0
}

function generateRandomKey() {
  const bytes = new Uint8Array(32)
  try {
    if (!globalThis.crypto?.getRandomValues) throw new Error('Secure randomness unavailable')
    globalThis.crypto.getRandomValues(bytes)
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    newKey.value = Array.from(bytes, value => alphabet[value & 63]).join('')
  } catch {
    message.error(t('当前环境无法安全生成随机密钥，请手动输入。', 'Secure key generation is unavailable in this environment. Enter a key manually.'))
  } finally {
    bytes.fill(0)
  }
}

function removeKey(index: number) {
  if (remoteRotationBlocksWrites.value) return
  keys.value.splice(index, 1)
  if (selectedIndex.value === index) {
    selectedIndex.value = keys.value.length ? 0 : -1
  } else if (selectedIndex.value > index) {
    selectedIndex.value--
  }
}

function selectKey(index: number) {
  if (remoteRotationBlocksWrites.value) return
  const key = keys.value[index]
  const persistedIndex = persistedKeys.indexOf(key)
  if (persistedIndex === -1) {
    selectedIndex.value = index
    return
  }

  try {
    localStorage.setItem(selectedStorageKey, String(persistedIndex))
    store.aeskey = key
    selectedIndex.value = index
  } catch {
    message.error(t('无法保存选中的密钥，请重试', 'Could not save the selected key. Try again.'))
  }
}

function handleSave() {
  if (remoteRotationBlocksWrites.value) return
  const serialized = JSON.stringify(keys.value)
  try {
    const previousIndex = localStorage.getItem(selectedStorageKey)
    localStorage.setItem(selectedStorageKey, String(selectedIndex.value))
    try {
      localStorage.setItem(keysStorageKey, serialized)
    } catch (error) {
      if (previousIndex === null) localStorage.removeItem(selectedStorageKey)
      else localStorage.setItem(selectedStorageKey, previousIndex)
      throw error
    }
    persistedKeys = [...keys.value]
    store.aesKeyList = serialized
    store.aeskey = keys.value[selectedIndex.value] ?? null
    message.success(t('密钥已保存', 'Keys saved'))
  } catch {
    message.error(t('保存密钥失败，请重试', 'Could not save your keys. Try again.'))
  }
}

function confirmReset() {
  if (remoteRotationBlocksWrites.value) return
  dialog.warning({
    title: t('清除所有 AES 密钥？', 'Clear all AES keys?'),
    content: t('将清除本机保存的 AES 密钥及其选择。账号密文会保留，读取对应条目仍需要原密钥，请先妥善保存密钥。', 'This removes the saved AES keys and selection. Account ciphertext is preserved, but reading each record still requires its original key. Keep the keys separately first.'),
    positiveText: t('清除密钥', 'Clear keys'),
    negativeText: t('取消', 'Cancel'),
    positiveButtonProps: { type: 'error' },
    onPositiveClick: () => {
      if (remoteRotationBlocksWrites.value) return false
      try {
        localStorage.removeItem(keysStorageKey)
        localStorage.removeItem(selectedStorageKey)
        persistedKeys = []
        keys.value = []
        selectedIndex.value = -1
        showKeys.value = false
        newKey.value = ''
        store.aesKeyList = ''
        store.aeskey = null
        message.success(t('密钥已清除', 'Keys cleared'))
      } catch {
        message.error(t('清除密钥失败，请重试', 'Could not clear your keys. Try again.'))
        return false
      }
    },
  })
}
</script>

<template>
  <n-card class="content-card">
    <div class="key-heading">
      <p>{{ t('选中已保存的密钥会立即生效。新增或移除密钥后，请保存密钥列表。', 'Selecting a saved key takes effect immediately. Save the list after adding or removing keys.') }}</p>
      <n-button
        v-if="keys.length"
        size="small"
        quaternary
        :aria-label="showKeys ? t('隐藏 AES 密钥', 'Hide AES keys') : t('显示 AES 密钥', 'Show AES keys')"
        :aria-pressed="showKeys"
        @click="showKeys = !showKeys"
      >
        <template #icon><component :is="showKeys ? EyeOff : Eye" :size="16" aria-hidden="true" /></template>
        {{ showKeys ? t('隐藏', 'Hide') : t('显示', 'Show') }}
      </n-button>
    </div>
    <p class="key-note">{{ t('当前 AES 密钥用于新增本地账号和读取对应条目。不同密钥加密的账号会显示无法解密，选择其原密钥即可读取；切换不会自动重加密或覆盖已有账号。', 'The active AES key encrypts new local accounts and reads matching records. Accounts encrypted with another key appear as unreadable until their original key is selected. Switching keys does not re-encrypt or overwrite existing accounts.') }}</p>

    <n-radio-group
      v-if="keys.length"
      :value="selectedIndex"
      name="active-aes-key"
      role="radiogroup"
      :aria-label="t('用于解密的 AES 密钥', 'AES key for decryption')"
      class="aes-list"
      :disabled="remoteRotationBlocksWrites"
      @update:value="selectKey"
    >
      <div v-for="(key, index) in keys" :key="key" class="key-row" :class="{ selected: selectedIndex === index }">
        <n-radio :value="index">{{ t(`密钥 ${index + 1}`, `Key ${index + 1}`) }}</n-radio>
        <code class="key-value">{{ showKeys ? key : maskKey(key) }}</code>
        <n-button
          circle
          quaternary
          size="small"
          type="error"
          :disabled="remoteRotationBlocksWrites"
          :aria-label="t(`移除密钥 ${index + 1}`, `Remove key ${index + 1}`)"
          @click="removeKey(index)"
        >
          <template #icon><Trash2 :size="16" aria-hidden="true" /></template>
        </n-button>
      </div>
    </n-radio-group>
    <div v-else class="key-empty">{{ t('暂无密钥', 'No keys yet') }}</div>

    <div class="key-entry">
      <n-input
        v-model:value="newKey"
        :disabled="remoteRotationBlocksWrites"
        class="key-input"
        type="password"
        show-password-on="click"
        :input-props="{ 'aria-label': t('新 AES 密钥', 'New AES key'), autocomplete: 'off' }"
        :placeholder="t('输入新 AES 密钥', 'Enter a new AES key')"
        @keydown.enter="addKeyOnEnter"
      />
      <n-button secondary :disabled="remoteRotationBlocksWrites" @click="generateRandomKey">
        <template #icon><Dices :size="16" aria-hidden="true" /></template>
        {{ t('随机生成', 'Generate random') }}
      </n-button>
      <n-button secondary type="primary" :disabled="remoteRotationBlocksWrites" @click="addKey">
        <template #icon><Plus :size="16" aria-hidden="true" /></template>
        {{ t('添加', 'Add') }}
      </n-button>
    </div>
    <div class="section-actions">
      <n-button secondary :disabled="remoteRotationBlocksWrites" @click="confirmReset">{{ t('清除密钥', 'Clear keys') }}</n-button>
      <n-button type="primary" :disabled="remoteRotationBlocksWrites" @click="handleSave">
        <template #icon><Save :size="17" aria-hidden="true" /></template>
        {{ t('保存密钥', 'Save keys') }}
      </n-button>
    </div>
  </n-card>
  <KeyRotationSettings @keys-changed="refreshKeys" />
</template>

<style scoped>
.key-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 14px;
}

.key-heading p,
.key-note {
  margin: 0;
  color: var(--pms-muted);
  font-size: 13px;
}

.key-note { margin-bottom: 14px; line-height: 1.65; }

.aes-list {
  display: grid;
  gap: 7px;
  width: 100%;
}

.key-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 5px 11px;
  min-width: 0;
  padding: 5px 8px 5px 11px;
  border: 1px solid var(--pms-line);
  border-radius: 14px;
  background: var(--pms-subtle);
}

.key-row.selected {
  border-color: var(--pms-focus);
  background: var(--pms-accent-soft);
}

.key-value {
  color: var(--pms-muted);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.key-empty {
  padding: 12px;
  border: 1px solid var(--pms-line);
  border-radius: 14px;
  background: var(--pms-subtle);
  color: var(--pms-muted);
  text-align: center;
}

.key-entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

@media (max-width: 520px) {
  .key-entry { grid-template-columns: minmax(0, 1fr) auto; }
  .key-input { grid-column: 1 / -1; }
}

.section-actions {
  margin-top: 18px;
}

@media (max-width: 350px) {
  .key-row {
    column-gap: 4px;
    padding-inline: 6px;
  }
}
</style>
