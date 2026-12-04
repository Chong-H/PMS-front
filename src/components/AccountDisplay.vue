<script setup lang="ts">
import { t } from '@/preferences'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Copy, Ellipsis, Eye, KeyRound, Pencil, ShieldCheck, Trash2 } from '@lucide/vue'
import { NButton, NDrawer, NDrawerContent, NDropdown, NForm, useMessage } from 'naive-ui'
import type { DropdownOption } from 'naive-ui'
import { deleteAccountAPI, updateAccountAPI } from '@/api'
import { getAccountCode, isTwoFactorAccount, useCodeClock } from '@/lib/accountCodes'
import { useCopyValue } from '@/lib/copyValue'
import type { AccountDto } from '@/pojo/AccountDto'
import { useAccDtosStore } from '@/stores/accDtos'
import { decryptAccountField, encrypt, encryptRotationField, generateIV } from '@/stores/decode'
import { accountEncryptionKey, dataMode, dataSourceRevision } from '@/dataMode'
import AccountFields from './AccountFields.vue'
import CountdownProgress from './CountdownProgress.vue'

const props = defineProps<{ account: AccountDto }>()
const emit = defineEmits<{ changed: [] }>()

const message = useMessage()
const accounts = useAccDtosStore()
let mounted = true
onBeforeUnmount(() => { mounted = false })

const accountName = computed(() => props.account.decryptionFailed ? t('无法解密的记录', 'Unreadable record') : props.account.web || t('未命名账号', 'Unnamed account'))
const isTwoFactor = computed(() => isTwoFactorAccount(props.account))
const pinLabel = computed(() => isTwoFactor.value ? t('2FA 密钥', '2FA secret') : t('密码', 'Password'))
const { windowStart, secondsLeft } = useCodeClock(isTwoFactor)
const totpCode = computed(() => getAccountCode(props.account, accountEncryptionKey.value, windowStart.value))
const copyValue = useCopyValue()

const actionsOpen = ref(false)
const drawerOpen = ref(false)
const drawerMode = ref<'details' | 'edit' | 'delete'>('details')
const drawerTitle = computed(() => ({ details: t('账号详情', 'Account details'), edit: t('编辑账号', 'Edit account'), delete: t('删除账号', 'Delete account') })[drawerMode.value])
const detailsReady = ref(false)
const deleteReady = ref(false)
const editSubmitting = ref(false)
const deleteSubmitting = ref(false)
const drawerSubmitting = computed(() => editSubmitting.value || deleteSubmitting.value)
const detailsBody = ref<HTMLElement | null>(null)
const editForm = reactive({ web: '', acc: '', pin: '', description: '', classify: '', IVacc: '', IVpin: '' })
const originalEditData = { ...editForm }
const editableCredentials = reactive({ acc: true, pin: true })
let initializingEditor = false

function regenerateIv(field: 'acc' | 'pin') {
  if (drawerSubmitting.value || !editableCredentials[field]) return
  try {
    editForm[field === 'acc' ? 'IVacc' : 'IVpin'] = generateIV()
  } catch (error) {
    // Never save changed plaintext with a previous nonce if randomness fails.
    editForm[field === 'acc' ? 'IVacc' : 'IVpin'] = ''
    message.error(error instanceof Error ? error.message : t('无法生成随机 IV', 'Could not generate a random IV'))
  }
}

for (const field of ['acc', 'pin'] as const) {
  watch(() => editForm[field], value => {
    if (initializingEditor || !drawerOpen.value || drawerMode.value !== 'edit') return
    const ivField = field === 'acc' ? 'IVacc' : 'IVpin'
    if (value === originalEditData[field]) editForm[ivField] = originalEditData[ivField]
    else regenerateIv(field)
  }, { flush: 'sync' })
}

watch(dataSourceRevision, () => { drawerOpen.value = false }, { flush: 'sync' })
const accountActions = computed<DropdownOption[]>(() => [
  { label: t('编辑账号', 'Edit account'), key: 'edit' },
  { label: t('删除账号', 'Delete account'), key: 'delete', props: { style: { color: 'var(--pms-danger)' } } },
])

function resolveValue(value: string | null, iv?: string | null): { text: string; copy: string | null } {
  if (!value) return { text: t('未填写', 'Not provided'), copy: null }
  if (!accountEncryptionKey.value) return { text: t('未选择 AES 密钥', 'No AES key selected'), copy: null }
  try {
    const resolved = decryptAccountField(value, accountEncryptionKey.value, iv, props.account.keyhash)
    if (resolved === null) throw new Error('Unable to decrypt')
    if (resolved) return { text: resolved, copy: resolved }
    if (resolved === '') return { text: t('未填写', 'Not provided'), copy: null }
  } catch {
    // Leave a readable status when the key cannot decrypt this value.
  }
  return { text: t('无法解密', 'Unable to decrypt'), copy: null }
}

const detailValues = computed(() => {
  if (!drawerOpen.value || drawerMode.value !== 'details' || !detailsReady.value) return null
  return {
    acc: resolveValue(props.account.acc, props.account.IVacc),
    pin: resolveValue(props.account.pin, props.account.IVpin),
  }
})

function copyTotp() {
  const code = getAccountCode(props.account, accountEncryptionKey.value)
  if (code) return copyValue(code, t('验证码', 'code'))
}

function copyDetail(field: 'acc' | 'pin') {
  const value = detailValues.value?.[field].copy
  if (value && detailsBody.value) {
    return copyValue(value, field === 'acc' ? t('账号', 'Account') : pinLabel.value, detailsBody.value)
  }
}

function openDetails() {
  if (drawerSubmitting.value || props.account.decryptionFailed) return
  detailsReady.value = false
  drawerMode.value = 'details'
  drawerOpen.value = true
}

function decryptForEdit(field: 'acc' | 'pin'): string {
  const value = props.account[field]
  editableCredentials[field] = true
  if (!value) return ''
  try {
    if (!accountEncryptionKey.value) throw new Error('Missing AES key')
    const iv = props.account[field === 'acc' ? 'IVacc' : 'IVpin']
    const plaintext = decryptAccountField(value, accountEncryptionKey.value, iv, props.account.keyhash)
    if (plaintext === null) throw new Error('Unable to decrypt')
    return plaintext
  } catch {
    editableCredentials[field] = false
    return ''
  }
}

function openEditor() {
  const { id, web, description, classify, IVacc, IVpin } = props.account
  if (id === null || drawerSubmitting.value || props.account.decryptionFailed) return

  initializingEditor = true
  Object.assign(editForm, {
    web: web ?? '',
    acc: decryptForEdit('acc'),
    pin: decryptForEdit('pin'),
    description: description ?? '',
    classify: classify ?? '',
    IVacc: IVacc ?? '',
    IVpin: IVpin ?? '',
  })
  Object.assign(originalEditData, editForm)
  initializingEditor = false
  drawerMode.value = 'edit'
  drawerOpen.value = true
}

function clearEditor() {
  if (drawerOpen.value) return
  Object.assign(editForm, { web: '', acc: '', pin: '', description: '', classify: '', IVacc: '', IVpin: '' })
  Object.assign(originalEditData, editForm)
}

async function submitEdit() {
  const account = props.account
  const id = account.id
  if (id === null || editSubmitting.value) return

  const accountChanged = editForm.acc !== originalEditData.acc || editForm.IVacc !== originalEditData.IVacc
  const pinChanged = editForm.pin !== originalEditData.pin || editForm.IVpin !== originalEditData.IVpin
  if ((accountChanged || pinChanged) && !accountEncryptionKey.value) {
    message.warning(t('请先在设置中选择 AES 密钥', 'Select an AES key in Settings first'))
    return
  }
  if (!accountChanged && !pinChanged
    && editForm.web === originalEditData.web
    && editForm.description === originalEditData.description
    && editForm.classify === originalEditData.classify) {
    message.info(t('账号信息没有改动', 'No changes to save'))
    drawerOpen.value = false
    return
  }

  editSubmitting.value = true
  const revision = dataSourceRevision.value
  let encrypting = true
  try {
    const key = accountEncryptionKey.value ?? ''
    // Historical rows keep the explicit marker for single-field updates: adding
    // a row-wide hash here would misclassify an untouched legacy CBC field.
    const encryptField = dataMode.value === 'remote' && /^[0-9a-f]{64}$/.test(account.keyhash ?? '')
      ? encryptRotationField : encrypt
    const patch: Partial<AccountDto> = { id }
    for (const field of ['web', 'description', 'classify'] as const) {
      if (editForm[field] !== originalEditData[field]) patch[field] = editForm[field] || null
    }
    if (accountChanged) {
      patch.acc = encryptField(editForm.acc, key, editForm.IVacc)
      patch.IVacc = editForm.IVacc
    }
    if (pinChanged) {
      patch.pin = encryptField(editForm.pin, key, editForm.IVpin)
      patch.IVpin = editForm.IVpin
    }
    encrypting = false
    await updateAccountAPI(patch)
    if (!mounted || revision !== dataSourceRevision.value) return
    accounts.updateAccount({ ...account, ...patch })
    drawerOpen.value = false
    message.success(t('账号已更新', 'Account updated'))
    emit('changed')
  } catch (error) {
    message.error((encrypting || dataMode.value === 'local') && error instanceof Error ? error.message : t('更新失败，请检查服务器配置或稍后重试', 'Update failed. Check your server settings and try again.'))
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
  const revision = dataSourceRevision.value
  try {
    await deleteAccountAPI(id)
    if (!mounted || revision !== dataSourceRevision.value) return
    accounts.removeAccount(id)
    drawerOpen.value = false
    message.success(t('账号已删除', 'Account deleted'))
    emit('changed')
  } catch (error) {
    message.error(dataMode.value === 'local' && error instanceof Error ? error.message : t('删除失败，请稍后重试', 'Deletion failed. Try again.'))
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
          <span
            v-if="account.classify"
            :title="account.classify"
            class="entry-category"
          >
            <span class="entry-tag">{{ account.classify }}</span>
          </span>
        </div>
        <p v-if="account.decryptionFailed" class="entry-description">{{ t('当前 AES 密钥不匹配，请选择对应密钥。原密文已保留。', 'The selected AES key does not match. Choose its matching key; the original ciphertext is preserved.') }}</p>
        <p v-else-if="account.description?.trim()" class="entry-description">{{ account.description }}</p>
      </div>
      <div v-if="!account.decryptionFailed" class="entry-actions">
        <n-button size="small" secondary type="primary" @click="openDetails">
          <template #icon><Eye :size="16" /></template>
          {{ t('查看', 'View') }}
        </n-button>
        <n-dropdown
          v-if="account.id !== null"
          v-model:show="actionsOpen"
          trigger="click"
          placement="bottom-end"
          :options="accountActions"
          :menu-props="() => ({ role: 'menu', 'aria-label': t('账号操作', 'Account actions') })"
          :node-props="() => ({ role: 'menuitem' })"
          @select="selectAction"
        >
          <n-button
            quaternary
            circle
            size="small"
            aria-haspopup="menu"
            :aria-expanded="actionsOpen"
            :aria-label="t(accountName + '的更多操作', 'More actions for ' + accountName)"
          >
            <template #icon><Ellipsis :size="19" /></template>
          </n-button>
        </n-dropdown>
      </div>
    </div>

    <div v-if="isTwoFactor" class="totp-row">
      <span class="totp-label">{{ t('2FA 验证码', '2FA code') }}</span>
      <span class="totp-code" :class="{ 'expires-soon': totpCode && secondsLeft <= 5 }">
        {{ totpCode || '—' }}
      </span>
      <n-button size="small" quaternary :disabled="!totpCode" @click="copyTotp">
        <template #icon><Copy :size="15" /></template>
        {{ t('复制', 'Copy') }}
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
        <template #header>
          <div class="drawer-heading">
            <span class="drawer-heading-title">{{ drawerTitle }}</span>
            <span v-if="drawerMode === 'details' && account.id !== null" class="detail-id" :aria-label="t('账号 ID', 'Account ID')">ID: {{ account.id }}</span>
          </div>
        </template>
        <div v-if="drawerMode === 'details'" class="drawer-body">
          <div class="detail-heading">
            <h2>{{ accountName }}</h2>
            <span v-if="account.classify" class="entry-category detail-category">{{ account.classify }}</span>
          </div>
          <p class="sr-only" role="status">{{ detailValues ? t('账号详情已显示', 'Account details are ready') : '' }}</p>
          <div v-if="detailValues" ref="detailsBody">
            <dl class="detail-fields">
              <div class="credential-field">
                <dt>{{ t('账号', 'Account') }}</dt>
                <dd>{{ detailValues.acc.text }}</dd>
                <dd class="credential-action">
                  <n-button size="small" secondary type="primary" :disabled="!detailValues.acc.copy" @click="copyDetail('acc')">
                    <template #icon><Copy :size="15" aria-hidden="true" /></template>
                    {{ t('复制账号', 'Copy account') }}
                  </n-button>
                </dd>
              </div>
              <div class="credential-field">
                <dt>{{ pinLabel }}</dt>
                <dd>{{ detailValues.pin.text }}</dd>
                <dd class="credential-action">
                  <n-button size="small" secondary type="primary" :disabled="!detailValues.pin.copy" @click="copyDetail('pin')">
                    <template #icon><Copy :size="15" aria-hidden="true" /></template>
                    {{ t('复制' + pinLabel, 'Copy ' + pinLabel) }}
                  </n-button>
                </dd>
              </div>
              <div v-if="account.description?.trim()"><dt>{{ t('备注', 'Notes') }}</dt><dd>{{ account.description }}</dd></div>
            </dl>
          </div>
          <CountdownProgress
            v-else-if="drawerOpen"
            :duration-ms="1000"
            :label="t('正在准备显示账号详情', 'Preparing account details')"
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
              :iv-acc="editForm.IVacc"
              :iv-pin="editForm.IVpin"
              :acc-disabled="!editableCredentials.acc"
              :pin-disabled="!editableCredentials.pin"
              @regenerate-iv="regenerateIv"
            />
          </n-form>
        </div>

        <div v-else class="drawer-body delete-confirmation">
          <span class="delete-icon" aria-hidden="true"><Trash2 :size="24" :stroke-width="1.8" /></span>
          <div class="delete-copy">
            <h2>{{ t('删除「' + accountName + '」？', 'Delete “' + accountName + '”?') }}</h2>
            <p>{{ t('删除后无法在应用内撤销。', 'Deleting this account cannot be undone.') }}</p>
          </div>
          <CountdownProgress
            v-if="drawerOpen && !deleteReady"
            :duration-ms="3000"
            :label="t('等待启用删除按钮', 'Waiting to enable deletion')"
            @complete="deleteReady = true"
          />
          <p class="sr-only" role="status">{{ deleteReady ? t('现在可以确认删除', 'You can now confirm deletion') : '' }}</p>
        </div>

        <template #footer>
          <div v-if="drawerMode === 'edit'" class="section-actions">
            <n-button :disabled="editSubmitting" @click="drawerOpen = false">{{ t('取消', 'Cancel') }}</n-button>
            <n-button type="primary" :loading="editSubmitting" @click="submitEdit">{{ t('保存修改', 'Save changes') }}</n-button>
          </div>
          <div v-else-if="drawerMode === 'delete'" class="section-actions">
            <n-button :disabled="deleteSubmitting" @click="drawerOpen = false">{{ t('取消', 'Cancel') }}</n-button>
            <n-button type="error" :disabled="!deleteReady || deleteSubmitting" :loading="deleteSubmitting" @click="submitDelete">
              {{ t('确认删除', 'Confirm deletion') }}
            </n-button>
          </div>
          <n-button v-else-if="detailValues && account.id !== null" secondary type="primary" @click="openEditor">
            <template #icon><Pencil :size="16" /></template>
            {{ t('编辑账号', 'Edit account') }}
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

.entry-category {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--pms-muted);
  font-size: 12px;
  line-height: 1.5;
}

.entry-category::before {
  content: '';
  flex: none;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--pms-accent);
}

.entry-tag {
  display: block;
  max-width: 16ch;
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

.drawer-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 16px;
  width: 100%;
  min-width: 0;
}

.drawer-heading-title {
  flex: 1 0 auto;
}

.detail-id {
  margin-left: auto;
  max-width: 100%;
  color: var(--pms-muted);
  font-family: Consolas, ui-monospace, monospace;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.detail-category {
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
