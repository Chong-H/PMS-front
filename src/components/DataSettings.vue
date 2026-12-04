<script setup lang="ts">
import { Download, HardDrive, KeyRound, Server, Upload } from '@lucide/vue'
import { NAlert, NButton, NCard, NForm, NFormItem, NInput, NRadio, NRadioGroup, useMessage } from 'naive-ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { dataMode } from '@/dataMode'
import { saveEncryptedBackup } from '@/lib/exportBackup'
import { exportLocalVaultSnapshot, localVaultReadError, localVaultUnreadableCount } from '@/lib/localVault'
import { changeDataMode, importLocalWorkspaceBackup, legacyVaultMigrationNeeded, openLocalWorkspace } from '@/localSecurity'
import { store } from '@/stores/storeAuth'
import { t } from '@/preferences'

const message = useMessage()
const hasActiveKey = computed(() => Boolean(store.aeskey))
const backupFile = ref<File | null>(null)
const backupInput = ref<HTMLInputElement | null>(null)
const backupPassword = ref('')
const errorText = ref('')
const importResult = ref('')
const legacyPassword = ref('')
const needsLegacyMigration = computed(() => Boolean(localVaultReadError.value) && legacyVaultMigrationNeeded())
const busy = ref<'mode' | 'import' | 'export' | 'migrate' | null>(null)
let mounted = true

function showError(error: unknown) {
  errorText.value = error instanceof Error ? error.message : t('操作失败，请重试。', 'The operation failed. Try again.')
}
function selectBackup(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  importResult.value = ''
  if (file && file.size > 20 * 1024 * 1024) {
    errorText.value = t('备份文件不能超过 20 MB。', 'Backup files must be 20 MB or smaller.')
    input.value = ''; backupFile.value = null
  } else { backupFile.value = file; errorText.value = '' }
}
async function changeMode(value: string | number | boolean) {
  if (busy.value || (value !== 'local' && value !== 'remote') || value === dataMode.value) return
  errorText.value = ''; busy.value = 'mode'
  try { await changeDataMode(value) }
  catch (error) { if (mounted) showError(error) }
  finally { if (mounted) busy.value = null }
}
async function importBackup() {
  if (busy.value) return
  errorText.value = ''; importResult.value = ''
  if (!backupFile.value) { errorText.value = t('请选择加密备份文件。', 'Choose an encrypted backup file.'); return }
  busy.value = 'import'
  const password = backupPassword.value || undefined
  try {
    const contents = await backupFile.value.text()
    if (!mounted) return
    const result = await importLocalWorkspaceBackup({ contents, password })
    if (mounted) {
      importResult.value = t(`已导入 ${result.imported} 条，跳过重复 ${result.skipped} 条。`, `Imported ${result.imported} records; skipped ${result.skipped} duplicates.`)
      backupFile.value = null
      if (backupInput.value) backupInput.value.value = ''
    }
  } catch (error) { if (mounted) showError(error) }
  finally { backupPassword.value = ''; if (mounted) busy.value = null }
}
async function exportBackup() {
  if (busy.value) return
  errorText.value = ''; busy.value = 'export'
  try {
    const contents = exportLocalVaultSnapshot()
    if (mounted && await saveEncryptedBackup(contents)) message.success(t('加密备份已导出', 'Encrypted backup exported'))
  } catch (error) { if (mounted) showError(error) }
  finally { if (mounted) busy.value = null }
}
async function migrateLegacyVault() {
  if (busy.value) return
  errorText.value = ''; busy.value = 'migrate'
  try { await openLocalWorkspace({ legacyPassword: legacyPassword.value || undefined }) }
  catch (error) { if (mounted) showError(error) }
  finally { legacyPassword.value = ''; if (mounted) busy.value = null }
}
watch(() => store.aeskey, () => { backupPassword.value = ''; legacyPassword.value = ''; errorText.value = '' })
onBeforeUnmount(() => { mounted = false; backupPassword.value = ''; legacyPassword.value = '' })
</script>

<template>
  <div class="data-settings">
    <n-card class="content-card">
      <n-radio-group :value="dataMode" :disabled="busy !== null" name="data-mode" :aria-label="t('数据模式', 'Data mode')" class="mode-options" @update:value="changeMode">
        <n-radio value="remote" class="mode-option" :class="{ selected: dataMode === 'remote' }"><span class="mode-copy"><strong><Server :size="17" />{{ t('远端模式', 'Remote mode') }}</strong><span>{{ t('连接已配置的服务器，使用远端账号库。', 'Connect to your configured server and use its vault.') }}</span></span></n-radio>
        <n-radio value="local" class="mode-option" :class="{ selected: dataMode === 'local' }"><span class="mode-copy"><strong><HardDrive :size="17" />{{ t('纯本地模式', 'Local only mode') }}</strong><span>{{ t('账号仅加密保存在当前设备，使用当前 AES 密钥读取。', 'Keep encrypted accounts on this device and read them with the active AES key.') }}</span></span></n-radio>
      </n-radio-group>
      <p class="mode-note">{{ t('切换数据模式时完成一次手势或系统验证，取消或失败则保留原模式。可在“安全验证”中添加手势。切换不会迁移或上传账号。', 'Changing data modes requires pattern or system verification. Cancellation or failure keeps the previous mode. Add a pattern in Security verification. Switching does not move or upload accounts.') }}</p>
      <RouterLink to="/settings/keys" class="key-link"><KeyRound :size="17" />{{ t('管理 AES 密钥', 'Manage AES keys') }}</RouterLink>
      <n-alert v-if="!hasActiveKey" type="info" class="key-notice">{{ t('请激活 AES 密钥以新增账号或解密对应条目。账号库备份仍可导入、导出。', 'Activate an AES key to add accounts or decrypt matching records. Vault backups can still be imported and exported.') }}</n-alert>
      <n-alert v-if="dataMode === 'local' && localVaultReadError" type="warning" class="key-notice">{{ localVaultReadError }}</n-alert>
      <n-alert v-if="dataMode === 'local' && localVaultUnreadableCount" type="info" class="key-notice">{{ t(`有 ${localVaultUnreadableCount} 条账号无法使用当前 AES 密钥解密。请选择对应密钥，原密文会保留。`, `${localVaultUnreadableCount} records cannot be decrypted with the active AES key. Select their matching key; the original ciphertext is preserved.`) }}</n-alert>
      <n-form v-if="dataMode === 'local' && needsLegacyMigration" label-placement="top" class="backup-form" :disabled="busy !== null" @submit.prevent="migrateLegacyVault">
        <p class="backup-note">{{ t('检测到旧版账号库，可使用原主密码转换；未填写时尝试原有凭据。成功解密后保留账号并转换格式。', 'A legacy vault was found. Convert it with its original master password, or leave this empty to use its existing credential. Accounts are preserved after successful decryption.') }}</p>
        <n-form-item :label="t('原账号库主密码（可选）', 'Original vault master password (optional)')" :label-props="{ for: 'legacy-vault-password' }" :show-feedback="false"><n-input v-model:value="legacyPassword" type="password" show-password-on="click" :input-props="{ id: 'legacy-vault-password', autocomplete: 'current-password' }" /></n-form-item>
        <div><n-button secondary attr-type="submit" :loading="busy === 'migrate'">{{ t('转换旧版账号库', 'Convert legacy vault') }}</n-button></div>
      </n-form>
    </n-card>
    <n-alert v-if="errorText" type="error" role="alert">{{ errorText }}</n-alert>
    <n-card class="content-card">
      <h2 class="backup-heading"><HardDrive :size="20" aria-hidden="true" />{{ t('账号库备份', 'Vault backups') }}</h2>
      <p class="backup-note">{{ t('导入备份会合并账号并保留现有账号。重复导入同一份新版备份会跳过重复条目；旧版备份成功解密后合并。新备份可保留不同 AES 密钥加密的条目，读取时选择对应密钥。', 'Import merges accounts while preserving existing records. Reimporting the same current-format backup skips duplicate records; older backups are decrypted before merging. Current backups preserve records encrypted with different AES keys; select the matching key to read them.') }}</p>
      <n-form label-placement="top" class="backup-form" :disabled="busy !== null" @submit.prevent="importBackup">
        <n-form-item :label="t('加密备份文件', 'Encrypted backup file')" :label-props="{ for: 'local-backup-file' }" :show-feedback="false"><input id="local-backup-file" ref="backupInput" class="backup-file" type="file" accept=".json,application/json" :disabled="busy !== null" @change="selectBackup" /></n-form-item>
        <n-form-item :label="t('旧备份密钥或密码（仅旧格式需要）', 'Legacy backup key or password (older formats only)')" :label-props="{ for: 'local-backup-password' }" :show-feedback="false"><n-input v-model:value="backupPassword" type="password" show-password-on="click" :input-props="{ id: 'local-backup-password', autocomplete: 'current-password' }" :placeholder="t('新备份无需填写', 'Leave empty for current backups')" /></n-form-item>
        <p class="backup-note">{{ t('旧版备份需用原 AES 密钥或原密码成功解密后导入。新备份不包含 AES 密钥，请另外妥善保存密钥。', 'Older backups must be decrypted with their original AES key or password before import. Current backups do not include AES keys; keep the keys separately.') }}</p>
        <div class="section-actions">
          <n-button type="primary" attr-type="submit" :loading="busy === 'import'"><template #icon><Upload :size="17" /></template>{{ t('导入账号库备份', 'Import vault backup') }}</n-button>
          <n-button secondary :disabled="busy !== null" :loading="busy === 'export'" @click="exportBackup"><template #icon><Download :size="17" /></template>{{ t('导出加密备份', 'Export encrypted backup') }}</n-button>
        </div>
      </n-form>
      <n-alert v-if="importResult" type="success" class="import-result" role="status">{{ importResult }}</n-alert>
    </n-card>
  </div>
</template>

<style scoped>
.data-settings, .mode-options, .backup-form { display: grid; gap: 14px; }
.mode-option { align-items: center; padding: 14px; border: 1px solid var(--pms-line); border-radius: 14px; background: var(--pms-subtle); }
.mode-option.selected { border-color: var(--pms-focus); background: var(--pms-accent-soft); }
.mode-copy { display: grid; gap: 5px; white-space: normal; }
.mode-copy strong, .backup-heading, .key-link { display: flex; align-items: center; gap: 8px; }
.mode-copy strong { color: var(--pms-text); font-size: 15px; font-weight: 680; }
.mode-copy > span, .mode-note, .backup-note { color: var(--pms-muted); font-size: 13px; line-height: 1.65; }
.mode-note { margin: 14px 0; }
.key-link { color: var(--pms-accent); flex-wrap: wrap; }
.key-notice, .import-result { margin-top: 14px; }
.backup-heading { margin: 0 0 14px; font-size: 17px; font-weight: 680; }
.backup-note { margin: 0; }
.backup-form { margin-top: 18px; }
.section-actions { display: flex; flex-wrap: wrap; gap: 10px; }
.backup-file { max-width: 100%; color: var(--pms-text); font: inherit; }
</style>
