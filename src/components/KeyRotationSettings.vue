<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Dices, RotateCw, Save } from '@lucide/vue'
import { NAlert, NButton, NCard, NCheckbox, NFormItem, NInput, NProgress, NSelect, useDialog } from 'naive-ui'
import { dataMode } from '@/dataMode'
import { t } from '@/preferences'
import { store } from '@/stores/storeAuth'
import { generateRotationKey, hashAesKey } from '@/stores/decode'
import { remoteRotationBusy } from '@/lib/rotationGuard'
import {
  checkBackup, lockRotation, manualBackup, refreshRotationState, restoreRotation,
  resumeRotation, rotationState, startRotation, unlockRotation,
} from '@/lib/keyRotation'

const emit = defineEmits<{ keysChanged: [] }>()
const dialog = useDialog()
const oldKey = ref(store.aeskey ?? '')
const retainedKeyCopy = ref('')
const targetKey = ref('')
const savedKeysRevision = ref(0)
const keysSaved = ref(false)
const working = ref(false)
const feedback = ref('')
const error = ref('')
const backupSame = ref<boolean | null>(null)
let mounted = true
const busy = computed(() => working.value || remoteRotationBusy.value)
const savedKeys = computed(() => {
  // Read again when the shared key list changes, including saves in the card above.
  void store.aesKeyList
  void savedKeysRevision.value
  try {
    const value: unknown = JSON.parse(localStorage.getItem('PMS_AESKEY_LIST') ?? '[]')
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
  } catch { return [] }
})
const oldKeyOptions = computed(() => savedKeys.value.map((key, index) => ({
  label: t('密钥 ', 'Key ') + (index + 1) + ' · ••••' + key.slice(-4), value: key,
})))
const session = computed(() => rotationState.session)
const restoringPending = computed(() => Boolean(session.value?.restorationRequested || session.value?.stage === 'restored'))
const resumable = computed(() => !restoringPending.value && Boolean(session.value?.table1.length))
const retryingPreparation = computed(() => rotationState.phase === 'paused' && !resumable.value && !session.value?.sent && !restoringPending.value)
const rotateLabel = computed(() => resumable.value
  ? t('核对并继续轮转', 'Verify and resume rotation')
  : retryingPreparation.value ? t('重试轮转准备', 'Retry rotation preparation') : t('开始密钥轮转', 'Start key rotation'))
const preparationStatus = computed(() => {
  const current = session.value
  if (!current || restoringPending.value) return ''
  if (current.table1.length) return t(
    `本次已生成 ${current.table1.length} 条目标密文。继续时先可靠保存并核对服务器记录，再复用原密文补发未完成记录；请保留旧、新密钥。`,
    `Target ciphertext has been generated for ${current.table1.length} records. Continuing first saves it reliably and checks server records, then reuses that ciphertext for unfinished records. Keep both keys.`,
  )
  if (current.sent) return t('本次已尝试发送批次，但本机目标密文不完整。请保留旧密钥并手动恢复备份。', 'Batches were attempted, but local target ciphertext is incomplete. Keep the old key and restore the backup manually.')
  if (!current.snapshotCaptured) {
    if (current.lock === 'locked') return t('普通接口已确认锁定，尚未取得完整账号快照，也未生成或发送目标密文。请重试轮转准备以读取快照。', 'Ordinary requests are confirmed locked. A complete account snapshot has not been read, and target ciphertext has not been generated or sent. Retry preparation to read the snapshot.')
    if (current.lock === 'unlocked') return t('普通接口已解锁，尚未保存账号快照或生成目标密文。重试轮转准备会重新检查备份并请求锁定。', 'Ordinary requests are unlocked. No account snapshot or target ciphertext has been saved. Retrying preparation will recheck the backup and request the lock.')
    return t('锁定结果尚未确认，尚未保存账号快照或生成目标密文。请重试轮转准备，重新核对备份并请求锁定。', 'The lock result is unconfirmed. No account snapshot or target ciphertext has been saved. Retry preparation to recheck the backup and request the lock.')
  }
  if (!current.snapshot.length) return t('账号快照为空，未发送任何轮转批次。请重试轮转准备，确认解除锁定后结束。', 'The account snapshot is empty and no rotation batches were sent. Retry preparation to confirm unlocking and finish.')
  return t(
    `本次已读取 ${current.snapshot.length} 条原始密文快照，尚未生成目标密文，也未发送轮转批次。请核对旧、新密钥后重试轮转准备。`,
    `An original ciphertext snapshot of ${current.snapshot.length} records has been read. Target ciphertext has not been generated and no batches were sent. Check both keys and retry preparation.`,
  )
})
const phaseLabel = computed(() => ({
  idle: t('尚未开始', 'Not started'), preparing: t('准备中', 'Preparing'),
  sending: t('发送中', 'Sending'), checking: t('核对中', 'Checking'),
  paused: t('已暂停', 'Paused'), completed: t('已完成', 'Completed'),
  restoring: t('恢复中', 'Restoring'),
})[rotationState.phase])
const progress = computed(() => rotationState.total > 0
  ? Math.min(100, Math.round(rotationState.completed / rotationState.total * 100)) : 0)

refreshRotationState()
watch(() => [store.apiBaseUrl, dataMode.value], () => {
  refreshRotationState()
  targetKey.value = ''; retainedKeyCopy.value = ''; keysSaved.value = false; oldKey.value = store.aeskey ?? ''
  feedback.value = ''; error.value = ''; backupSame.value = null
})
watch([oldKey, targetKey], () => { keysSaved.value = false; feedback.value = '' }, { flush: 'sync' })
onBeforeUnmount(() => { mounted = false; oldKey.value = ''; targetKey.value = ''; retainedKeyCopy.value = '' })

async function run(operation: () => Promise<unknown>, success?: string) {
  if (busy.value || dataMode.value !== 'remote') return
  working.value = true; error.value = ''; feedback.value = ''
  try {
    await operation()
    if (mounted && success) feedback.value = success
  } catch (failure) {
    if (mounted) error.value = failure instanceof Error ? failure.message : t('操作失败，请重试。', 'The operation failed. Try again.')
  } finally { if (mounted) working.value = false }
}

function generateTargetKey() {
  if (busy.value || session.value?.sent || restoringPending.value) return
  try {
    targetKey.value = generateRotationKey(oldKey.value)
    error.value = ''
  } catch {
    error.value = t('无法安全生成新密钥，请先选择有效旧密钥并确认环境支持安全随机源。', 'Could not securely generate a new key. Select a valid old key and use an environment with secure randomness.')
  }
}

function persistKeyWithoutActivating(key: string) {
  hashAesKey(key)
  const previous: unknown = JSON.parse(localStorage.getItem('PMS_AESKEY_LIST') ?? '[]')
  if (!Array.isArray(previous) || previous.some(key => typeof key !== 'string')) throw new Error('Invalid key list')
  const keys = previous as string[]
  if (!keys.includes(key)) keys.push(key)
  const serialized = JSON.stringify(keys)
  localStorage.setItem('PMS_AESKEY_LIST', serialized)
  if (localStorage.getItem('PMS_AESKEY_LIST') !== serialized) throw new Error('Key was not saved')
  store.aesKeyList = serialized
  savedKeysRevision.value++
  emit('keysChanged')
}

function saveTargetKey() {
  if (busy.value) return
  try {
    persistKeyWithoutActivating(targetKey.value)
    feedback.value = t('新密钥已保存，当前 AES 密钥未切换。请另行妥善保存旧、新密钥。', 'The new key is saved. The active AES key has not changed. Keep separate copies of both keys.')
    error.value = ''
  } catch {
    error.value = t('保存新密钥失败，请检查密钥长度与本机存储。', 'Could not save the new key. Check its length and device storage.')
  }
}

function saveRetainedOldKey() {
  if (busy.value) return
  try {
    const key = retainedKeyCopy.value
    persistKeyWithoutActivating(key)
    oldKey.value = key
    retainedKeyCopy.value = ''
    feedback.value = t('旧密钥已保存并用于恢复核对，当前 AES 密钥未切换。请明确点击手动恢复。', 'The old key is saved and selected for restoration verification. The active AES key has not changed. Choose Restore full backup explicitly to proceed.')
    error.value = ''
  } catch {
    error.value = t('保存旧密钥失败，请检查独立保管副本、密钥长度与本机存储。', 'Could not save the old key. Check the retained copy, key length, and device storage.')
  }
}

function validateKeys(needOld: boolean) {
  if (!keysSaved.value) throw new Error(t('请确认旧、新密钥都已另外妥善保存。', 'Confirm that both keys are safely saved separately.'))
  if (!savedKeys.value.includes(targetKey.value)) throw new Error(t('请先保存新密钥（不激活）。', 'Save the new key without activating it first.'))
  const targetHash = hashAesKey(targetKey.value)
  if (needOld) {
    if (!savedKeys.value.includes(oldKey.value)) throw new Error(t('请选择已保存的旧密钥。', 'Select a saved old key.'))
    if (hashAesKey(oldKey.value) === targetHash) throw new Error(t('新、旧密钥必须不同。', 'The new key must differ from the old key.'))
  }
}

function rotate() {
  if (restoringPending.value) return
  void run(async () => {
    validateKeys(!resumable.value)
    if (resumable.value) await resumeRotation(targetKey.value)
    else await startRotation(oldKey.value, targetKey.value)
    if (mounted) feedback.value = rotationState.total === 0
      ? t('账号库为空，无需轮转。', 'The vault is empty; no rotation is needed.')
      : t('全部记录已核对，普通接口已解锁，新密钥已激活。', 'All records are verified, ordinary requests are unlocked, and the new key is active.')
  })
}

function check() {
  void run(async () => {
    backupSame.value = await checkBackup()
  })
}

function currentServer() { return store.apiBaseUrl.trim().replace(/\/+$/, '') }
function sameConfirmedServer(server: string) {
  if (dataMode.value === 'remote' && server === currentServer()) return true
  error.value = t('服务器或数据模式已改变，请在当前服务器重新确认操作。', 'The server or data mode changed. Confirm the action again for the current server.')
  return false
}

function confirmUnlock() {
  if (busy.value) return
  const server = currentServer()
  dialog.warning({
    title: t('解除普通接口锁？', 'Unlock ordinary requests?'),
    content: t('尚未发送批次时可结束准备。已经发送过批次时，必须先核对全部 ID 与目标 keyhash；未完成则继续轮转或手动恢复。', 'Preparation may end before any batch is sent. After sending, all IDs and target key hashes must be verified first. Continue rotation or restore the backup if incomplete.'),
    positiveText: t('核对并解锁', 'Verify and unlock'), negativeText: t('取消', 'Cancel'),
    onPositiveClick: () => sameConfirmedServer(server)
      ? run(unlockRotation, t('普通接口锁已解除。', 'Ordinary requests are unlocked.')) : false,
  })
}

function confirmRestore() {
  if (busy.value) return
  if (!oldKey.value || !savedKeys.value.includes(oldKey.value)) {
    error.value = t('请先选择已保存的旧密钥。恢复密文仍需要原密钥才能解密。', 'Select the saved old key first. Restored ciphertext still needs its original key.')
    return
  }
  const retainedOldKey = oldKey.value
  const server = currentServer()
  dialog.warning({
    title: t('手动恢复服务器备份？', 'Restore the server backup?'),
    content: t('这会用最近一次手动备份恢复服务器完整账号数据。请勿在其他客户端同时操作。恢复成功并核对完整内容后选回旧密钥，再解除普通接口锁。', 'This restores the complete server vault from the last manual backup. Do not operate from another client at the same time. After restoration and full verification, the old key is selected before ordinary requests are unlocked.'),
    positiveText: t('恢复完整备份', 'Restore full backup'), negativeText: t('取消', 'Cancel'),
    positiveButtonProps: { type: 'error' },
    onPositiveClick: () => sameConfirmedServer(server)
      ? run(() => restoreRotation(retainedOldKey), t('备份已恢复，旧密钥已选回，普通接口已解锁。', 'The backup is restored, the old key is selected, and ordinary requests are unlocked.')) : false,
  })
}
</script>

<template>
  <n-card class="content-card rotation-card">
    <h2 class="rotation-heading"><RotateCw :size="20" aria-hidden="true" />{{ t('远端密钥轮转', 'Remote key rotation') }}</h2>
    <n-alert v-if="dataMode !== 'remote'" type="info">{{ t('密钥轮转管理用于远端账号库。请先切换到远端模式。', 'Key rotation management applies to the remote vault. Switch to remote mode first.') }}</n-alert>
    <template v-else>
      <n-alert type="warning">{{ t('请勿在多个客户端同时轮转、备份或恢复。', 'Do not rotate, back up, or restore from multiple clients at the same time.') }}</n-alert>
      <p class="rotation-note">{{ t('先手动备份完整账号库，再生成并保管新密钥。轮转、重试和失败都不会自动备份或恢复；全部核对并成功解锁前不会激活新密钥。', 'Back up the complete vault manually, then generate and retain a new key. Rotation, retries, and failures never create or restore backups automatically. The new key activates only after verification and successful unlock.') }}</p>
      <div class="rotation-actions">
        <n-button secondary :disabled="busy || !!session" @click="run(manualBackup, t('完整服务器备份已保存。', 'The complete server backup is saved.'))">{{ t('手动备份完整数据', 'Back up full vault') }}</n-button>
        <n-button secondary :disabled="busy" @click="check">{{ t('检查完整备份', 'Check full backup') }}</n-button>
        <n-button secondary :disabled="busy || !!session" @click="run(lockRotation)">{{ t('锁定普通接口', 'Lock ordinary requests') }}</n-button>
        <n-button secondary :disabled="busy" @click="confirmUnlock">{{ t('解除普通接口锁', 'Unlock ordinary requests') }}</n-button>
        <n-button secondary type="error" :disabled="busy" @click="confirmRestore">{{ t('手动恢复完整备份', 'Restore full backup') }}</n-button>
      </div>
      <n-alert v-if="backupSame !== null" :type="backupSame ? 'success' : 'warning'">{{ backupSame ? t('当前数据与备份的全部内容一致。开始锁定时后端还会重新检查。', 'Every field matches the backup. The server will check again when locking.') : t('当前数据与备份不一致，不能开始轮转。请检查或重新手动备份。', 'The vault differs from its backup. Check it or create a new manual backup before rotation.') }}</n-alert>
      <div class="rotation-keys">
        <n-form-item :label="t('保留的旧 AES 密钥', 'Retained old AES key')" :show-feedback="false">
          <n-select v-model:value="oldKey" :options="oldKeyOptions" :disabled="busy" :placeholder="t('选择已保存的旧密钥', 'Select a saved old key')" :aria-label="t('轮转旧密钥', 'Old rotation key')" />
        </n-form-item>
        <details class="retained-key-import">
          <summary>{{ t('从独立保管副本导入旧密钥', 'Import an old key from a separately retained copy') }}</summary>
          <p class="rotation-note">{{ t('本机密钥列表丢失时，可粘贴之前保管的旧密钥用于手动恢复。保存不会激活密钥，也不会自动恢复或解除锁定。', 'If the device key list was lost, paste the old key you retained separately for manual restoration. Saving does not activate it, restore data, or unlock requests.') }}</p>
          <n-form-item :label="t('旧密钥副本', 'Retained old key copy')" :show-feedback="false" :label-props="{ for: 'rotation-retained-key' }">
            <n-input v-model:value="retainedKeyCopy" type="password" show-password-on="click" :disabled="busy" :input-props="{ id: 'rotation-retained-key', autocomplete: 'off', spellcheck: false }" />
          </n-form-item>
          <n-button secondary :disabled="busy || !retainedKeyCopy" @click="saveRetainedOldKey"><template #icon><Save :size="16" /></template>{{ t('保存旧密钥（不激活）', 'Save old key without activating') }}</n-button>
        </details>
        <n-form-item :label="t('目标 AES 密钥', 'Target AES key')" :show-feedback="false" :label-props="{ for: 'rotation-target-key' }">
          <n-input v-model:value="targetKey" type="password" show-password-on="click" :disabled="busy" :input-props="{ id: 'rotation-target-key', autocomplete: 'off', spellcheck: false }" :placeholder="t('生成新密钥，或填入先前保存的目标密钥以续传', 'Generate a new key, or enter the saved target key to resume')" />
        </n-form-item>
      </div>
      <div class="rotation-actions">
        <n-button secondary :disabled="busy || !!session?.sent || restoringPending" @click="generateTargetKey"><template #icon><Dices :size="16" /></template>{{ t('生成轮转新密钥', 'Generate rotation key') }}</n-button>
        <n-button secondary :disabled="busy || !targetKey" @click="saveTargetKey"><template #icon><Save :size="16" /></template>{{ t('保存新密钥（不激活）', 'Save new key without activating') }}</n-button>
      </div>
      <n-checkbox v-model:checked="keysSaved" :disabled="busy">{{ t('我已另行妥善保存旧、新密钥；本机保存不能代替独立保管。', 'I have safely saved separate copies of both keys. Device storage does not replace keeping independent copies.') }}</n-checkbox>
      <div class="rotation-status" role="status" aria-live="polite">
        <strong>{{ phaseLabel }}</strong>
        <span v-if="rotationState.step">{{ t('当前步骤：', 'Current step: ') }}{{ rotationState.step }}</span>
        <span v-if="rotationState.total">{{ rotationState.completed }} / {{ rotationState.total }} {{ t('条已核对', 'records verified') }}</span>
        <n-progress v-if="rotationState.total" type="line" :percentage="progress" :processing="busy" />
        <span v-if="preparationStatus" class="rotation-note">{{ preparationStatus }}</span>
      </div>
      <n-alert v-if="error || rotationState.error" type="error" role="alert">{{ error || rotationState.error }}</n-alert>
      <n-alert v-if="restoringPending" type="warning">{{ t('本次已发起恢复，不能再发送轮转批次。请点击“手动恢复完整备份”继续恢复核对和解锁。', 'Restoration has been requested. Rotation batches cannot be sent. Use Restore full backup to continue restoration verification and unlocking.') }}</n-alert>
      <n-alert v-if="rotationState.notice && !feedback" type="info" role="status">{{ rotationState.notice }}</n-alert>
      <n-alert v-if="feedback" type="success" role="status">{{ feedback }}</n-alert>
      <div class="rotation-actions">
        <n-button type="primary" :disabled="busy || restoringPending || !keysSaved || !targetKey || (!resumable && !oldKey) || !rotationState.available" :loading="busy" @click="rotate"><template #icon><RotateCw :size="17" /></template>{{ rotateLabel }}</n-button>
      </div>
    </template>
  </n-card>
</template>

<style scoped>
.rotation-card { margin-top: 20px; }
.rotation-card :deep(.n-card-content) { display: grid; gap: 15px; }
.rotation-heading { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 17px; }
.rotation-note { margin: 0; color: var(--pms-muted); font-size: 13px; line-height: 1.65; }
.rotation-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.rotation-keys { display: grid; gap: 14px; }
.retained-key-import { padding: 12px; border: 1px solid var(--pms-line); border-radius: 12px; }
.retained-key-import > :not(summary) { margin-top: 12px; }
.retained-key-import summary { cursor: pointer; color: var(--pms-muted); font-size: 13px; line-height: 1.65; }
.rotation-status { display: grid; gap: 8px; }
.rotation-status > span { color: var(--pms-muted); font-size: 13px; }
</style>
