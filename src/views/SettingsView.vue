<template>
  <section class="workspace-page settings-page">
    <PageHeader title="设置" description="配置服务器连接和用于解密账号的 AES 密钥。">
      <template #actions>
        <n-button secondary @click="confirmReset">重置配置</n-button>
        <n-button type="primary" @click="handleSave">
          <template #icon><Save :size="17" /></template>
          保存配置
        </n-button>
      </template>
    </PageHeader>

    <n-form class="settings-form" label-placement="top">
      <n-card class="content-card">
        <div class="settings-heading">
          <h2 class="section-title"><Server :size="18" aria-hidden="true" /> 服务器连接</h2>
        </div>
        <div class="settings-fields">
          <n-form-item label="API 地址" :label-props="{ for: 'server-url' }" :show-feedback="false">
            <n-input
              v-model:value="apiBaseUrl"
              :input-props="{ id: 'server-url', inputmode: 'url', spellcheck: false }"
              placeholder="输入后端 API 地址"
              clearable
            />
          </n-form-item>
          <n-form-item label="后端鉴权密钥" :label-props="{ for: 'server-key' }" :show-feedback="false">
            <n-input
              v-model:value="backendAuthKey"
              type="password"
              show-password-on="click"
              :input-props="{ id: 'server-key', autocomplete: 'off' }"
              placeholder="输入后端鉴权密钥"
            />
          </n-form-item>
        </div>
      </n-card>

      <n-card class="content-card">
        <div class="settings-heading">
          <h2 class="section-title"><KeyRound :size="18" aria-hidden="true" /> AES 密钥</h2>
          <n-button
            v-if="aesKeys.length"
            size="small"
            quaternary
            :aria-label="showKeys ? '隐藏 AES 密钥' : '显示 AES 密钥'"
            :aria-pressed="showKeys"
            @click="showKeys = !showKeys"
          >
            <template #icon>
              <component :is="showKeys ? EyeOff : Eye" :size="16" />
            </template>
            {{ showKeys ? '隐藏' : '显示' }}
          </n-button>
        </div>

        <p class="section-note">选中的密钥立即用于解密。点击保存可保留密钥列表。</p>

        <n-radio-group
          v-if="aesKeys.length"
          :value="selectedIndex"
          name="active-aes-key"
          role="radiogroup"
          aria-label="用于解密的 AES 密钥"
          class="aes-list"
          @update:value="selectKey"
        >
          <div v-for="(key, index) in aesKeys" :key="key" class="key-row" :class="{ selected: selectedIndex === index }">
            <n-radio :value="index">密钥 {{ index + 1 }}</n-radio>
            <code class="key-value">{{ showKeys ? key : maskKey(key) }}</code>
            <n-button
              circle
              quaternary
              size="small"
              type="error"
              :aria-label="'移除密钥 ' + (index + 1)"
              @click="removeKey(index)"
            >
              <template #icon><Trash2 :size="16" /></template>
            </n-button>
          </div>
        </n-radio-group>
        <div v-else class="key-empty">暂无密钥</div>

        <div class="key-entry">
          <n-input
            v-model:value="newKeyInput"
            type="password"
            show-password-on="click"
            :input-props="{ 'aria-label': '新 AES 密钥', autocomplete: 'off' }"
            placeholder="输入新 AES 密钥"
            @keydown.enter="addKeyOnEnter"
          />
          <n-button secondary type="primary" @click="addKey">
            <template #icon><Plus :size="16" /></template>
            添加
          </n-button>
        </div>
      </n-card>
    </n-form>
  </section>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { NButton, NCard, NForm, NFormItem, NInput, NRadio, NRadioGroup, useDialog, useMessage } from 'naive-ui';
import { Eye, EyeOff, KeyRound, Plus, Save, Server, Trash2 } from '@lucide/vue';
import PageHeader from '@/components/PageHeader.vue';
import { store } from '@/stores/storeAuth';

const LS_KEYS = 'PMS_AESKEY_LIST';
const LS_SELECTED = 'PMS_AESKEY_SELECTED';
const LS_AUTH_KEY = 'PMS_BACKEND_AUTH_KEY';
const LS_API_BASE_URL = 'PMS_API_BASE_URL';

const message = useMessage();
const dialog = useDialog();
const showKeys = ref(false);
const aesKeys = ref<string[]>([]);
const selectedIndex = ref(-1);
const newKeyInput = ref('');
const backendAuthKey = ref('');
const apiBaseUrl = ref('');

function loadFromStorage() {
  // 加载 AES 密钥列表
  try {
    const raw = localStorage.getItem(LS_KEYS);
    const savedKeys: unknown = raw ? JSON.parse(raw) : [];
    aesKeys.value = Array.isArray(savedKeys)
      ? savedKeys.filter((key): key is string => typeof key === 'string')
      : [];
  } catch {
    aesKeys.value = [];
  }

  // 加载选中索引
  const savedIdx = localStorage.getItem(LS_SELECTED);
  const index = savedIdx === null ? 0 : parseInt(savedIdx, 10);
  selectedIndex.value = index >= 0 && index < aesKeys.value.length
    ? index
    : (aesKeys.value.length ? 0 : -1);

  // 加载后端鉴权 key
  backendAuthKey.value = store.backendAuthKey || localStorage.getItem(LS_AUTH_KEY) || '';

  // 加载后端 API Base URL
  apiBaseUrl.value = store.apiBaseUrl || localStorage.getItem(LS_API_BASE_URL) || 'https://proxy.chonghe.dpdns.org/api/pms-bak';
}

function saveToStorage() {
  // 保存 AES 密钥列表
  localStorage.setItem(LS_KEYS, JSON.stringify(aesKeys.value));
  localStorage.setItem(LS_SELECTED, String(selectedIndex.value));

  // 同步到 store
  store.aesKeyList = JSON.stringify(aesKeys.value);
  store.aeskey = selectedIndex.value >= 0 && selectedIndex.value < aesKeys.value.length
    ? aesKeys.value[selectedIndex.value]
    : null;

  // 保存后端鉴权 key
  store.backendAuthKey = backendAuthKey.value;
  localStorage.setItem(LS_AUTH_KEY, backendAuthKey.value);

  // 保存后端 API Base URL
  const normalizedBaseUrl = apiBaseUrl.value.trim().replace(/\/+$/, '');
  store.apiBaseUrl = normalizedBaseUrl;
  localStorage.setItem(LS_API_BASE_URL, normalizedBaseUrl);
}

function maskKey(key: string) {
  return '••••••••' + (key.length > 4 ? key.slice(-4) : '');
}

function addKeyOnEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  addKey();
}

function addKey() {
  const trimmed = newKeyInput.value.trim();
  if (!trimmed) return;
  if (aesKeys.value.includes(trimmed)) {
    message.warning('该密钥已存在');
    return;
  }
  aesKeys.value.push(trimmed);
  newKeyInput.value = '';
  // 如果这是第一个 key，自动选中
  if (selectedIndex.value < 0) {
    selectedIndex.value = 0;
  }
}

function removeKey(idx: number) {
  aesKeys.value.splice(idx, 1);
  if (selectedIndex.value === idx) {
    selectedIndex.value = aesKeys.value.length > 0 ? 0 : -1;
  } else if (selectedIndex.value > idx) {
    selectedIndex.value--;
  }
}

function selectKey(idx: number) {
  selectedIndex.value = idx;
  // 选中即生效，立即更新解密密钥
  store.aeskey = aesKeys.value[idx] || null;
  localStorage.setItem(LS_SELECTED, String(idx));
}

function handleSave() {
  try {
    saveToStorage();
    message.success('配置已保存');
  } catch (error) {
    console.error('保存失败:', error);
    message.error('保存配置失败，请重试');
  }
}

function confirmReset() {
  dialog.warning({
    title: '重置配置？',
    content: '将清除本机保存的服务器地址、鉴权密钥和 AES 密钥。',
    positiveText: '重置配置',
    negativeText: '取消',
    positiveButtonProps: { type: 'error' },
    onPositiveClick: handleReset,
  });
}

function handleReset() {
  showKeys.value = false;
  aesKeys.value = [];
  selectedIndex.value = -1;
  newKeyInput.value = '';
  backendAuthKey.value = '';
  apiBaseUrl.value = '';
  localStorage.removeItem(LS_KEYS);
  localStorage.removeItem(LS_SELECTED);
  localStorage.removeItem(LS_AUTH_KEY);
  localStorage.removeItem(LS_API_BASE_URL);
  store.aesKeyList = '';
  store.aeskey = null;
  store.backendAuthKey = '';
  store.apiBaseUrl = '';
  message.success('配置已重置');
}

onMounted(() => {
  loadFromStorage();
});
</script>

<style scoped>
.settings-page {
  max-width: 790px;
}

.settings-form,
.settings-fields,
.aes-list {
  display: grid;
  gap: 14px;
}

.settings-form,
.aes-list {
  width: 100%;
}

.settings-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  margin-bottom: 13px;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--pms-text);
}

.section-title svg {
  flex-shrink: 0;
  color: var(--pms-accent);
}

.section-note {
  margin: 0 0 14px;
  color: var(--pms-muted);
  font-size: 13px;
}

.aes-list {
  gap: 7px;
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
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

@media (max-width: 350px) {
  .key-row {
    column-gap: 4px;
    padding-inline: 6px;
  }
}
</style>
