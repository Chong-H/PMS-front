<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Copy, Ellipsis, Eye, KeyRound, Pencil, ShieldCheck, Trash2 } from '@lucide/vue'
import { NButton, NDrawer, NDrawerContent, NDropdown, NForm, NTag, useMessage } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import { deleteAccountAPI, updateAccountAPI } from '@/api'
import { generateTOTP } from '@/lib/totp'
import type { AccountDto } from '@/pojo/AccountDto'
import { useAccDtosStore } from '@/stores/accDtos'
import { decrypt, encrypt } from '@/stores/decode'
import { store } from '@/stores/storeAuth'
import AccountFields from './AccountFields.vue'
import CountdownProgress from './CountdownProgress.vue'

const props = defineProps<{ account: AccountDto }>()
const emit = defineEmits<{ changed: [] }>()

const message = useMessage()
const accounts = useAccDtosStore()

const accountName = computed(() => props.account.web || '未命名账号')
const isTwoFactor = computed(() => props.account.classify?.trim().toLowerCase() === '2fa')
const pinLabel = computed(() => isTwoFactor.value ? '2FA 密钥' : '密码')
const totpCode = ref('')
const totpValid = ref(true)

const actionsOpen = ref(false)
const drawerOpen = ref(false)
const drawerMode = ref<'details' | 'edit' | 'delete'>('details')
const drawerTitles = { details: '账号详情', edit: '编辑账号', delete: '删除账号' }
const drawerTitle = computed(() => drawerTitles[drawerMode.value])
const detailsReady = ref(false)
const deleteReady = ref(false)
const editSubmitting = ref(false)
const deleteSubmitting = ref(false)
const drawerSubmitting = computed(() => editSubmitting.value || deleteSubmitting.value)
const detailsBody = ref<HTMLElement | null>(null)
const editForm = reactive({ web: '', acc: '', pin: '', description: '', classify: '' })
const originalEditData = { ...editForm }
const accountActions: DropdownOption[] = [
  { label: '编辑账号', key: 'edit' },
  { label: '删除账号', key: 'delete', props: { style: { color: 'var(--pms-danger)' } } },
]

function resolveValue(value: string | null): { text: string; copy: string | null } {
  if (!value) return { text: '未填写', copy: null }
  if (!store.aeskey) return { text: '未选择 AES 密钥', copy: null }
  try {
    const resolved = decrypt(value, store.aeskey)
    if (resolved) return { text: resolved, copy: resolved }
  } catch {
    // Leave a readable status when the key cannot decrypt this value.
  }
  return { text: '无法解密', copy: null }
}

const detailValues = computed(() => {
  if (!drawerOpen.value || drawerMode.value !== 'details' || !detailsReady.value) return null
  return {
    acc: resolveValue(props.account.acc),
    pin: resolveValue(props.account.pin),
  }
})

function refreshTotp() {
  totpCode.value = ''
  if (!isTwoFactor.value || !store.aeskey || !props.account.pin) return

  try {
    const secret = decrypt(props.account.pin, store.aeskey)
    if (!secret) return
    totpCode.value = generateTOTP(secret)
    const remaining = 30 - (Math.floor(Date.now() / 1000) % 30)
    totpValid.value = remaining > 5
  } catch {
    totpValid.value = false
  }
}

watch(isTwoFactor, (enabled, _, onCleanup) => {
  refreshTotp()
  if (enabled) {
    const timer = window.setInterval(refreshTotp, 1000)
    onCleanup(() => window.clearInterval(timer))
  }
}, { immediate: true })

async function copyValue(value: string, label: string, container = document.body) {
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    if (!container.isConnected) return
    const field = document.createElement('textarea')
    const previousFocus = document.activeElement
    field.value = value
    field.readOnly = true
    field.tabIndex = -1
    field.style.position = 'fixed'
    field.style.opacity = '0'
    container.appendChild(field)
    try {
      field.select()
      if (!document.execCommand('copy')) {
        message.error('无法复制' + label)
        return
      }
    } catch {
      message.error('无法复制' + label)
      return
    } finally {
      field.remove()
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
    }
  }

  message.success(label + '已复制')
}

function copyTotp() {
  const code = totpCode.value
  if (code) return copyValue(code, '验证码')
}

function copyDetail(field: 'acc' | 'pin') {
  const value = detailValues.value?.[field].copy
  if (value && detailsBody.value) {
    return copyValue(value, field === 'acc' ? '账号' : pinLabel.value, detailsBody.value)
  }
}

function openDetails() {
  if (drawerSubmitting.value) return
  detailsReady.value = false
  drawerMode.value = 'details'
  drawerOpen.value = true
}

function decryptForEdit(value: string | null): string {
  if (!value || !store.aeskey) return value ?? ''
  try {
    return decrypt(value, store.aeskey) ?? value
  } catch {
    return value
  }
}

function openEditor() {
  const { id, web, acc, pin, description, classify } = props.account
  if (id === null || drawerSubmitting.value) return

  Object.assign(editForm, {
    web: web ?? '',
    acc: decryptForEdit(acc),
    pin: decryptForEdit(pin),
    description: description ?? '',
    classify: classify ?? '',
  })
  Object.assign(originalEditData, editForm)
  drawerMode.value = 'edit'
  drawerOpen.value = true
}

function clearEditor() {
  if (drawerOpen.value) return
  Object.assign(editForm, { web: '', acc: '', pin: '', description: '', classify: '' })
  Object.assign(originalEditData, editForm)
}

async function submitEdit() {
  const account = props.account
  const id = account.id
  if (id === null || editSubmitting.value) return

  const accountChanged = editForm.acc !== originalEditData.acc
  const pinChanged = editForm.pin !== originalEditData.pin
  if (!accountChanged && !pinChanged
    && editForm.web === originalEditData.web
    && editForm.description === originalEditData.description
    && editForm.classify === originalEditData.classify) {
    message.info('账号信息没有改动')
    drawerOpen.value = false
    return
  }

  editSubmitting.value = true
  try {
    const key = store.aeskey ?? ''
    const updated: AccountDto = {
      id,
      web: editForm.web || null,
      description: editForm.description || null,
      classify: editForm.classify || null,
      acc: accountChanged ? (editForm.acc ? encrypt(editForm.acc, key) : null) : account.acc,
      pin: pinChanged ? (editForm.pin ? encrypt(editForm.pin, key) : null) : account.pin,
    }
    await updateAccountAPI(updated)
    accounts.updateAccount(updated)
    drawerOpen.value = false
    message.success('账号已更新')
    emit('changed')
  } catch {
    message.error('更新失败，请检查服务器配置或稍后重试')
  } finally {
    editSubmitting.value = false
  }
}

function openDeleteConfirmation() {
  if (props.account.id === null || drawerSubmitting.value) return
  deleteReady.value = false
  drawerMode.value = 'delete'
  drawerOpen.value = true
}

async function submitDelete() {
  const id = props.account.id
  if (id === null || !drawerOpen.value || drawerMode.value !== 'delete'
    || !deleteReady.value || drawerSubmitting.value) return

  deleteSubmitting.value = true
  try {
    await deleteAccountAPI(id)
    accounts.removeAccount(id)
    drawerOpen.value = false
    message.success('账号已删除')
    emit('changed')
  } catch {
    message.error('删除失败，请稍后重试')
  } finally {
    deleteSubmitting.value = false
  }
}

function selectAction(key: string | number) {
  if (key === 'edit') openEditor()
  if (key === 'delete') openDeleteConfirmation()
}
</script>

<template>
  <article class="account-entry">
    <div class="entry-main">
      <span class="entry-icon" aria-hidden="true">
        <component :is="isTwoFactor ? ShieldCheck : KeyRound" :size="20" :stroke-width="1.8" />
      </span>
      <div class="entry-info">
        <div class="entry-heading">
          <h3>{{ accountName }}</h3>
          <n-tag
            v-if="account.classify"
            :title="account.classify"
            :type="isTwoFactor ? 'info' : 'default'"
            size="small"
            :bordered="false"
            round
          >
            <span class="entry-tag">{{ account.classify }}</span>
          </n-tag>
        </div>
        <p v-if="account.description?.trim()" class="entry-description">{{ account.description }}</p>
      </div>
      <div class="entry-actions">
        <n-button size="small" secondary type="primary" @click="openDetails">
          <template #icon><Eye :size="16" /></template>
          查看
        </n-button>
        <n-dropdown
          v-if="account.id !== null"
          v-model:show="actionsOpen"
          trigger="click"
          placement="bottom-end"
          :options="accountActions"
          :menu-props="() => ({ role: 'menu', 'aria-label': '账号操作' })"
          :node-props="() => ({ role: 'menuitem' })"
          @select="selectAction"
        >
          <n-button
            quaternary
            circle
            size="small"
            aria-haspopup="menu"
            :aria-expanded="actionsOpen"
            :aria-label="accountName + '的更多操作'"
          >
            <template #icon><Ellipsis :size="19" /></template>
          </n-button>
        </n-dropdown>
      </div>
    </div>

    <div v-if="isTwoFactor" class="totp-row">
      <span class="totp-label">2FA 验证码</span>
      <span class="totp-code" :class="{ 'expires-soon': totpCode && !totpValid }">
        {{ totpCode || '—' }}
      </span>
      <n-button size="small" quaternary :disabled="!totpCode" @click="copyTotp">
        <template #icon><Copy :size="15" /></template>
        复制
      </n-button>
    </div>

    <n-drawer
      v-model:show="drawerOpen"
      class="vault-drawer"
      width="var(--pms-drawer-width)"
      :aria-label="drawerTitle"
      :mask-closable="drawerMode !== 'edit' && !drawerSubmitting"
      :close-on-esc="!drawerSubmitting"
      @after-leave="clearEditor"
    >
      <n-drawer-content
        :title="drawerTitle"
        :closable="!drawerSubmitting"
        :body-content-style="{ padding: '0' }"
      >
        <div v-if="drawerMode === 'details'" class="drawer-body">
          <div class="detail-heading">
            <h2>{{ accountName }}</h2>
            <n-tag v-if="account.classify" size="small" round>{{ account.classify }}</n-tag>
          </div>
          <p class="sr-only" role="status">{{ detailValues ? '账号详情已显示' : '' }}</p>
          <div v-if="detailValues" ref="detailsBody">
            <dl class="detail-fields">
              <div class="credential-field">
                <dt>账号</dt>
                <dd>{{ detailValues.acc.text }}</dd>
                <dd class="credential-action">
                  <n-button size="small" secondary type="primary" :disabled="!detailValues.acc.copy" @click="copyDetail('acc')">
                    <template #icon><Copy :size="15" aria-hidden="true" /></template>
                    复制账号
                  </n-button>
                </dd>
              </div>
              <div class="credential-field">
                <dt>{{ pinLabel }}</dt>
                <dd>{{ detailValues.pin.text }}</dd>
                <dd class="credential-action">
                  <n-button size="small" secondary type="primary" :disabled="!detailValues.pin.copy" @click="copyDetail('pin')">
                    <template #icon><Copy :size="15" aria-hidden="true" /></template>
                    复制{{ pinLabel }}
                  </n-button>
                </dd>
              </div>
              <div v-if="account.description?.trim()"><dt>备注</dt><dd>{{ account.description }}</dd></div>
            </dl>
          </div>
          <CountdownProgress
            v-else-if="drawerOpen"
            :duration-ms="1000"
            label="正在准备显示账号详情"
            @complete="detailsReady = true"
          />
        </div>

        <div v-else-if="drawerMode === 'edit'" class="drawer-body">
          <n-form
            label-placement="top"
            :disabled="editSubmitting"
            @submit.prevent="submitEdit"
          >
            <AccountFields
              v-model:web="editForm.web"
              v-model:acc="editForm.acc"
              v-model:pin="editForm.pin"
              v-model:description="editForm.description"
              v-model:classify="editForm.classify"
            />
          </n-form>
        </div>

        <div v-else class="drawer-body delete-confirmation">
          <span class="delete-icon" aria-hidden="true"><Trash2 :size="24" :stroke-width="1.8" /></span>
          <div class="delete-copy">
            <h2>删除「{{ accountName }}」？</h2>
            <p>删除后无法在应用内撤销。</p>
          </div>
          <CountdownProgress
            v-if="drawerOpen && !deleteReady"
            :duration-ms="3000"
            label="等待启用删除按钮"
            @complete="deleteReady = true"
          />
          <p class="sr-only" role="status">{{ deleteReady ? '现在可以确认删除' : '' }}</p>
        </div>

        <template #footer>
          <div v-if="drawerMode === 'edit'" class="section-actions">
            <n-button :disabled="editSubmitting" @click="drawerOpen = false">取消</n-button>
            <n-button type="primary" :loading="editSubmitting" @click="submitEdit">保存修改</n-button>
          </div>
          <div v-else-if="drawerMode === 'delete'" class="section-actions">
            <n-button :disabled="deleteSubmitting" @click="drawerOpen = false">取消</n-button>
            <n-button type="error" :disabled="!deleteReady || deleteSubmitting" :loading="deleteSubmitting" @click="submitDelete">
              确认删除
            </n-button>
          </div>
          <n-button v-else-if="detailValues && account.id !== null" secondary type="primary" @click="openEditor">
            <template #icon><Pencil :size="16" /></template>
            编辑账号
          </n-button>
        </template>
      </n-drawer-content>
    </n-drawer>
  </article>
</template>

<style scoped>
.account-entry {
  min-width: 0;
  padding: 15px 17px;
}

.entry-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px 12px;
}

.entry-icon {
  display: grid;
  width: 43px;
  height: 43px;
  place-items: center;
  border-radius: 50%;
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}

.entry-info {
  min-width: 0;
}

.entry-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 8px;
  min-width: 0;
}

.entry-heading h3 {
  min-width: 0;
  margin: 0;
  color: var(--pms-text);
  font-size: 16px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.entry-tag {
  display: block;
  max-width: 10ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-description {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  margin: 4px 0 0;
  color: var(--pms-muted);
  overflow-wrap: anywhere;
}

.entry-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
}

.totp-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px 10px;
  margin-top: 11px;
  padding: 5px 7px 5px 11px;
  border-radius: 16px;
  background: var(--pms-subtle);
}

.totp-label {
  color: var(--pms-muted);
  font-size: 12px;
}

.totp-code {
  color: var(--pms-text);
  font-family: Consolas, ui-monospace, monospace;
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  letter-spacing: 0.11em;
}

.totp-code.expires-soon {
  color: var(--pms-danger);
}

.detail-heading {
  display: grid;
  justify-items: start;
  gap: 7px;
  margin-bottom: 16px;
}

.detail-heading h2 {
  margin: 0;
  color: var(--pms-text);
  font-size: 22px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.detail-heading :deep(.n-tag) {
  max-width: 100%;
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
}

.detail-fields {
  display: grid;
  gap: 8px;
  margin: 0;
}

.detail-fields > div {
  min-width: 0;
  padding: 11px 13px;
  border: 1px solid var(--pms-line);
  border-radius: 15px;
  background: var(--pms-subtle);
}

.detail-fields dt {
  color: var(--pms-muted);
  font-size: 12px;
}

.detail-fields dd {
  margin: 3px 0 0;
  color: var(--pms-text);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.credential-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 12px;
  align-items: center;
}

.credential-field > dt,
.credential-field > dd {
  grid-column: 1;
}

.credential-field > .credential-action {
  grid-column: 2;
  grid-row: 1 / 3;
  margin: 0;
  white-space: normal;
}

.delete-confirmation {
  display: grid;
  gap: 16px;
}

.delete-icon {
  display: grid;
  width: 48px;
  height: 48px;
  place-items: center;
  border-radius: 50%;
  background: var(--pms-subtle);
  color: var(--pms-danger);
}

.delete-copy h2 {
  margin: 0;
  font-size: 22px;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.delete-copy p {
  margin: 8px 0 0;
  color: var(--pms-muted);
}

@media (max-width: 420px) {
  .account-entry {
    padding: 13px 12px;
  }

  .entry-main {
    column-gap: 8px;
  }

  .entry-icon {
    width: 38px;
    height: 38px;
  }
}
</style>
