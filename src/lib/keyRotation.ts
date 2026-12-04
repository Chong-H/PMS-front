import { reactive } from 'vue'
import {
  backupAccountsAPI, checkAccountBackupAPI, getAllAccAPI, restoreAccountBackupAPI,
  rotateAccountsAPI, setRotationLockAPI,
} from '@/api'
import { dataMode, dataSourceRevision } from '@/dataMode'
import { t } from '@/preferences'
import type { AccountDto } from '@/pojo/AccountDto'
import {
  decryptAccountField, decryptRotationField, encryptRotationField, generateIV, hashAesKey,
} from '@/stores/decode'
import { store } from '@/stores/storeAuth'
import { remoteRotationBusy, remoteRotationPending, remoteRotationScope } from './rotationGuard'
import { ApiRequestError } from './apiError'

export interface RotationItem {
  id: number
  acc: string
  IVacc: string
  pin: string
  IVpin: string
  keyhash: string
}
export interface RotationSession {
  version: 1
  scope: string
  oldKeyhash: string
  targetKeyhash: string
  snapshot: AccountDto[]
  snapshotCaptured: boolean
  table1: RotationItem[]
  sent: boolean
  restorationRequested?: boolean
  lock: 'unknown' | 'locked' | 'unlocked'
  stage: 'locked' | 'ready' | 'restored' | 'verified'
}
type Phase = 'idle' | 'preparing' | 'sending' | 'checking' | 'paused' | 'completed' | 'restoring'
export const rotationState = reactive({
  phase: 'idle' as Phase, total: 0, completed: 0, error: '', notice: '', step: '',
  session: null as RotationSession | null, available: false,
})

const PREFIX = 'PMS_KEY_ROTATION_V1:'
const hashPattern = /^[0-9a-f]{64}$/
// Keep each user action bounded. Further retries are explicit and always reread first.
const MAX_PASSES = 3
class RotationError extends Error {}
function fail(zh: string, en: string): never { throw new RotationError(t(zh, en)) }
function scope() { return store.apiBaseUrl.trim().replace(/\/+$/, '') }
function storageKey(server = scope()) { return PREFIX + encodeURIComponent(server) }
function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
function idsOf(rows: { id: number | null }[]): Set<number> {
  const ids = new Set<number>()
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id! <= 0 || ids.has(row.id!)) {
      fail('记录 ID 无效或重复，已暂停，请检查服务器数据。', 'Invalid or duplicate record IDs. Check the server data.')
    }
    ids.add(row.id!)
  }
  return ids
}
function sameIds(expected: { id: number | null }[], actual: { id: number | null }[]) {
  const ids = idsOf(expected)
  const current = idsOf(actual)
  if (ids.size !== current.size || [...ids].some(id => !current.has(id))) {
    fail('记录 ID 集合发生变化，已暂停。请检查缺失或新增记录，不会自动插入或删除。', 'The record ID set changed. Check missing or added records; no records will be inserted or deleted automatically.')
  }
}
function validateSession(value: unknown, server: string): RotationSession {
  if (!object(value) || value.version !== 1 || value.scope !== server
    || typeof value.oldKeyhash !== 'string' || (value.oldKeyhash !== '' && !hashPattern.test(value.oldKeyhash))
    || typeof value.targetKeyhash !== 'string' || (value.targetKeyhash !== '' && !hashPattern.test(value.targetKeyhash))
    || !Array.isArray(value.snapshot) || !Array.isArray(value.table1)
    || typeof value.snapshotCaptured !== 'boolean' || typeof value.sent !== 'boolean'
    || !['unknown', 'locked', 'unlocked'].includes(value.lock as string)
    || !['locked', 'ready', 'restored', 'verified'].includes(value.stage as string)) {
    fail('本地轮换进度损坏，请保留旧密钥并手动恢复服务器备份。', 'Local rotation progress is damaged. Keep the old key and manually restore the server backup.')
  }
  const session = value as unknown as RotationSession
  if (!session.snapshot.every(object) || !session.table1.every(object)) {
    fail('本地轮换进度损坏，请手动恢复备份。', 'Local rotation progress is damaged. Restore the backup manually.')
  }
  idsOf(session.snapshot)
  if (session.table1.length) {
    sameIds(session.snapshot, session.table1)
    for (const item of session.table1) {
      if (item.keyhash !== session.targetKeyhash || !hashPattern.test(item.keyhash)
        || !['acc', 'pin', 'IVacc', 'IVpin'].every(field => typeof item[field as keyof RotationItem] === 'string')) {
        fail('本地目标密文不完整，请手动恢复备份。', 'Local target ciphertext is incomplete. Restore the backup manually.')
      }
    }
  }
  if (session.sent && !session.restorationRequested && session.stage !== 'restored' && (!session.snapshotCaptured || !session.table1.length)) {
    fail('本地目标密文丢失，请保留旧密钥并手动恢复备份。', 'Local target ciphertext is missing. Keep the old key and restore the backup manually.')
  }
  return session
}

/** No key or decrypted credential is part of the durable journal. */
function persist(session: RotationSession) {
  rotationState.session = session
  remoteRotationScope.value = session.scope
  remoteRotationPending.value = true
  try {
    const serialized = JSON.stringify(session)
    localStorage.setItem(storageKey(session.scope), serialized)
    if (localStorage.getItem(storageKey(session.scope)) !== serialized) throw new Error('Storage readback failed')
  } catch {
    fail('无法可靠保存轮换密文，已暂停且不会继续发送。请释放本机存储后重试，或手动恢复备份。', 'Rotation ciphertext could not be saved reliably. Sending is paused. Free device storage and retry, or restore the backup manually.')
  }
}
function clearSession() {
  try {
    localStorage.removeItem(storageKey())
    if (localStorage.getItem(storageKey()) !== null) throw new Error('Storage readback failed')
  } catch {
    fail('无法清除已结束的本地轮换进度，请重试核对。', 'Finished local rotation progress could not be cleared. Retry verification.')
  }
  rotationState.session = null
  remoteRotationPending.value = false
  remoteRotationScope.value = null
}
function discardOldAccountCache() {
  // A subsequent view must not hydrate ciphertext from before rotation/restoration.
  try { localStorage.removeItem('PMS_CACHED_ACCOUNTS') } catch { /* The live server remains authoritative. */ }
}
export function refreshRotationState() {
  const server = scope()
  rotationState.available = dataMode.value === 'remote' && Boolean(server)
  if (remoteRotationBusy.value) return
  rotationState.error = ''; rotationState.notice = ''; rotationState.step = ''
  rotationState.total = 0; rotationState.completed = 0; rotationState.session = null
  remoteRotationPending.value = false; remoteRotationScope.value = null
  rotationState.phase = 'idle'
  if (!rotationState.available) return
  try {
    const raw = localStorage.getItem(storageKey(server))
    if (!raw) return
    remoteRotationScope.value = server; remoteRotationPending.value = true
    const session = validateSession(JSON.parse(raw), server)
    rotationState.session = session
    rotationState.total = session.snapshot.length
    rotationState.phase = 'paused'
    rotationState.notice = t('检测到未结束的轮换。请继续核对或手动恢复；不会自动发送或恢复。', 'Unfinished rotation found. Continue verification or restore manually. Nothing is sent or restored automatically.')
  } catch {
    // Unknown journal state must block ordinary edits too.
    remoteRotationScope.value = server; remoteRotationPending.value = true
    rotationState.phase = 'paused'
    rotationState.error = t('无法读取轮换进度。请保留旧密钥并手动恢复服务器备份。', 'Rotation progress cannot be read. Keep the old key and restore the server backup manually.')
  }
}

interface Context { check(): void; activate(key: string): void; step<T>(operation: () => Promise<T>, label: string): Promise<T> }
async function run(operation: (context: Context) => Promise<void>) {
  if (remoteRotationBusy.value) fail('正在处理轮换操作，请稍候。', 'A rotation operation is running. Please wait.')
  if (dataMode.value !== 'remote' || !scope()) fail('请先切换到远端模式并配置服务器。', 'Select remote mode and configure a server first.')
  const server = scope()
  let revision = dataSourceRevision.value
  const check = () => {
    if (scope() !== server || dataMode.value !== 'remote' || dataSourceRevision.value !== revision) {
      fail('服务器、数据模式或 AES 密钥已更改，操作已暂停。请切回原服务器后继续。', 'The server, data mode, or AES key changed. Return to the original server to continue.')
    }
  }
  const context: Context = {
    check,
    activate(key) { check(); activateSavedKey(key); revision = dataSourceRevision.value },
    async step(operation, label) {
      check(); rotationState.step = label
      const value = await operation(); check(); return value
    },
  }
  remoteRotationBusy.value = true
  rotationState.error = ''; rotationState.notice = ''; rotationState.step = ''
  try { await operation(context) }
  catch (error) {
    if (scope() === server) {
      rotationState.phase = 'paused'
      rotationState.error = error instanceof RotationError || error instanceof ApiRequestError
        ? error.message : t('当前步骤未完成，已暂停。请保留已有进度后重试。', 'The current step could not finish. Keep the saved progress and retry.')
      if (error instanceof ApiRequestError && ['network', 'timeout', 'canceled'].includes(error.kind)) {
        rotationState.error += t(' 请求中断不表示回滚；重试时会先核对服务器状态。', ' An interrupted request does not imply rollback. Retrying verifies server state first.')
      }
    }
    throw error instanceof RotationError ? error : new RotationError(rotationState.error || t('操作已暂停。', 'The operation is paused.'))
  } finally {
    remoteRotationBusy.value = false
    if (scope() !== server || dataMode.value !== 'remote') refreshRotationState()
  }
}
function blankSession(): RotationSession {
  return { version: 1, scope: scope(), oldKeyhash: '', targetKeyhash: '', snapshot: [], snapshotCaptured: false,
    table1: [], sent: false, lock: 'unknown', stage: 'locked' }
}
function requireSavedKey(key: string) {
  let keys: unknown
  try { keys = JSON.parse(localStorage.getItem('PMS_AESKEY_LIST') || '[]') } catch { keys = [] }
  if (!Array.isArray(keys) || !keys.includes(key)) {
    fail('请先可靠保存旧、新 AES 密钥，再开始或继续操作。', 'Save both AES keys reliably before starting or continuing.')
  }
  try { return hashAesKey(key) } catch { fail('AES 密钥格式无效，请选择有效密钥。', 'Invalid AES key. Select a valid key.') }
}
function activateSavedKey(key: string) {
  requireSavedKey(key)
  try {
    const serialized = localStorage.getItem('PMS_AESKEY_LIST')!
    const keys = JSON.parse(serialized) as string[]
    const selected = String(keys.indexOf(key))
    localStorage.setItem('PMS_AESKEY_SELECTED', selected)
    if (localStorage.getItem('PMS_AESKEY_SELECTED') !== selected) throw new Error('Storage readback failed')
    store.aesKeyList = serialized
    store.aeskey = key
  } catch {
    fail('服务器已解锁，但无法激活已保存的 AES 密钥。请重试完成核对。', 'The server is unlocked, but the saved AES key could not be activated. Retry verification.')
  }
}

export async function manualBackup() {
  await run(async ctx => {
    if (remoteRotationPending.value) fail('存在未结束的轮换，不能覆盖备份。请先继续或手动恢复。', 'An unfinished rotation prevents replacing the backup. Continue or restore manually first.')
    await ctx.step(backupAccountsAPI, t('手动备份完整数据', 'Back up the complete vault'))
    rotationState.notice = t('已手动备份完整服务器数据。', 'A complete server backup was created manually.')
  })
}
export async function checkBackup(): Promise<boolean> {
  let same = false
  await run(async ctx => {
    same = await ctx.step(checkAccountBackupAPI, t('检查完整备份', 'Check the complete backup'))
    rotationState.notice = same ? t('备份与当前数据的全部内容一致。', 'The backup matches all current data.')
      : t('备份与当前数据不一致。请检查或重新手动备份。', 'The backup differs from the current data. Check it or create a new manual backup.')
  })
  return same
}
async function lockAndSnapshot(ctx: Context) {
  if (remoteRotationPending.value && !rotationState.session) {
    fail('本地进度不可读，请手动恢复备份。', 'Local progress is unreadable. Restore the backup manually.')
  }
  let session = rotationState.session
  if (session) {
    if (session.sent || session.table1.length || session.stage !== 'locked') {
      fail('已有待完成的轮换，请使用继续核对。', 'A rotation is already pending. Continue verification.')
    }
    if (session.lock === 'locked' && session.snapshotCaptured) return session
  }
  rotationState.phase = 'preparing'
  if (!await ctx.step(checkAccountBackupAPI, t('开始前检查完整备份', 'Check the complete backup before starting'))) {
    fail('备份与当前数据不一致，轮换已停止。请检查或重新手动备份。', 'The backup differs from current data. Check it or create a new manual backup before rotating.')
  }
  session ??= blankSession()
  // Journal before requesting the lock: a lost response must not silently enable edits.
  persist(session)
  if (!await ctx.step(() => setRotationLockAPI(true), t('锁定普通接口', 'Lock ordinary requests'))) fail('服务器未确认锁定，已暂停。', 'The server did not confirm the lock. Rotation is paused.')
  session.lock = 'locked'; persist(session)
  const snapshot = await ctx.step(getAllAccAPI, t('读取原始密文快照', 'Read the original ciphertext snapshot'))
  idsOf(snapshot)
  // Persist only the original encrypted credential fields and IDs. Decrypted values
  // and unrelated plaintext metadata never enter the rotation journal.
  session.snapshot = snapshot.map(row => ({ id: row.id, acc: row.acc, pin: row.pin,
    IVacc: row.IVacc, IVpin: row.IVpin, keyhash: row.keyhash ?? null, web: null, description: null, classify: null }))
  session.snapshotCaptured = true; persist(session)
  rotationState.total = snapshot.length
  return session
}
async function finishEmpty(ctx: Context) {
  if (await ctx.step(() => setRotationLockAPI(false), t('空库解除锁定', 'Unlock the empty vault'))) fail('服务器未确认解锁。', 'The server did not confirm unlocking.')
  clearSession()
  rotationState.phase = 'completed'
  rotationState.notice = t('账号库为空，无需轮换；已解除锁定。', 'The vault is empty. No rotation is needed; the lock has been released.')
}
export async function lockRotation() {
  await run(async ctx => {
    const session = await lockAndSnapshot(ctx)
    if (!session.snapshot.length) return finishEmpty(ctx)
    rotationState.phase = 'paused'
    rotationState.notice = t('已锁定并保存原始密文快照，可准备轮换。', 'The server is locked and the original ciphertext snapshot is saved. Ready to prepare rotation.')
  })
}
function decryptSnapshot(session: RotationSession, oldKey: string) {
  // Finish ALL decryption before creating or sending any target batch.
  try {
    return session.snapshot.map(row => {
      if (typeof row.acc !== 'string' || typeof row.pin !== 'string') throw new Error('Missing ciphertext')
      const oldHash = hashAesKey(oldKey)
      if (row.keyhash != null && row.keyhash !== oldHash) throw new Error('Wrong key version')
      const acc = decryptAccountField(row.acc, oldKey, row.IVacc, row.keyhash)
      const pin = decryptAccountField(row.pin, oldKey, row.IVpin, row.keyhash)
      if (acc === null || pin === null) throw new Error('Decryption failed')
      return { id: row.id!, acc, pin }
    })
  } catch {
    fail('存在无法使用旧密钥解密的记录，未发送任何新批次。请核对旧密钥及历史 IV，或手动解锁结束准备。', 'Some records cannot be decrypted with the old key. No new batches were sent. Check the old key and historical IVs, or unlock manually to end preparation.')
  }
}
function authenticateTargets(session: RotationSession, newKey: string) {
  try {
    for (const item of session.table1) {
      decryptRotationField(item.acc, newKey, item.IVacc)
      decryptRotationField(item.pin, newKey, item.IVpin)
    }
  } catch {
    fail('本地目标密文无法用新密钥验证，已暂停。请检查新密钥或手动恢复备份。', 'Saved target ciphertext cannot be verified with the new key. Check the key or restore the backup manually.')
  }
}
async function reconcile(ctx: Context, session: RotationSession) {
  rotationState.phase = 'checking'
  const rows = await ctx.step(getAllAccAPI, t('读取并核对记录 ID 与目标密钥版本', 'Read and verify record IDs and target key versions'))
  sameIds(session.snapshot, rows)
  const pending = new Set(rows.filter(row => row.keyhash !== session.targetKeyhash).map(row => row.id!))
  rotationState.total = session.snapshot.length
  rotationState.completed = rows.length - pending.size
  return session.table1.filter(row => pending.has(row.id))
}
async function finish(ctx: Context, session: RotationSession, newKey: string) {
  session.stage = 'verified'; session.lock = 'unknown'; persist(session)
  if (await ctx.step(() => setRotationLockAPI(false), t('完成核对后解除锁定', 'Unlock after completion verification'))) fail('服务器未确认解锁，新密钥尚未激活。', 'The server did not confirm unlocking. The new key has not been activated.')
  session.lock = 'unlocked'; persist(session)
  // This is intentionally after the confirmed unlock response.
  activateSavedKey(newKey)
  discardOldAccountCache()
  clearSession()
  rotationState.phase = 'completed'
  rotationState.notice = t('全部记录已核对，服务器已解锁，新密钥已激活。旧密钥和服务器备份仍需妥善保留。', 'All records are verified, the server is unlocked, and the new key is active. Keep the old key and server backup safely.')
}
async function sendAndVerify(ctx: Context, session: RotationSession, newKey: string) {
  sameIds(session.snapshot, session.table1)
  authenticateTargets(session, newKey)
  // Includes retry after any lost response; never assume a timeout rolled back.
  let pending = await reconcile(ctx, session)
  if (pending.length && (session.stage === 'verified' || session.lock !== 'locked')) {
    fail('已核对完成后的数据发生变化，不能在锁状态不明时重发。请检查服务器或手动恢复备份。', 'Data changed after completion verification. Resending with an unconfirmed lock is not allowed. Check the server or restore the backup manually.')
  }
  const size = Math.max(Math.ceil(session.snapshot.length / 10), 10)
  for (let pass = 0; pending.length && pass < MAX_PASSES; pass++) {
    rotationState.phase = 'sending'
    for (let offset = 0; offset < pending.length; offset += size) {
      ctx.check()
      session.sent = true; persist(session)
      await ctx.step(() => rotateAccountsAPI(pending.slice(offset, offset + size)), t(`发送本轮第 ${Math.floor(offset / size) + 1} 批密文`, `Send ciphertext batch ${Math.floor(offset / size) + 1} of this pass`))
    }
    pending = await reconcile(ctx, session)
  }
  if (pending.length) fail('部分记录尚未达到目标密钥版本，已暂停。请点击继续核对，只补发未完成记录。', 'Some records have not reached the target key version. Continue verification to resend only unfinished records.')
  await finish(ctx, session, newKey)
}
export async function startRotation(oldKey: string, newKey: string) {
  await run(async ctx => {
    const oldHash = requireSavedKey(oldKey)
    const targetHash = requireSavedKey(newKey)
    if (oldHash === targetHash) fail('新、旧实际 AES 密钥不能相同。', 'The actual old and new AES keys must differ.')
    let session = rotationState.session
    if (session?.table1.length || session?.sent) fail('已有目标密文，请使用继续核对，不要重新生成。', 'Target ciphertext already exists. Continue verification without regenerating it.')
    session = await lockAndSnapshot(ctx)
    if (!session.snapshot.length) return finishEmpty(ctx)
    session.oldKeyhash = oldHash; session.targetKeyhash = targetHash; persist(session)
    rotationState.step = t('使用旧密钥全量解密快照', 'Decrypt the complete snapshot with the old key')
    const plaintext = decryptSnapshot(session, oldKey)
    try {
      rotationState.step = t('生成并自检目标密文', 'Generate and verify target ciphertext')
      session.table1 = plaintext.map(row => {
        const IVacc = generateIV(); const IVpin = generateIV()
        const acc = encryptRotationField(row.acc, newKey, IVacc)
        const pin = encryptRotationField(row.pin, newKey, IVpin)
        if (decryptRotationField(acc, newKey, IVacc) !== row.acc || decryptRotationField(pin, newKey, IVpin) !== row.pin) throw new Error('Encryption self-check failed')
        return { id: row.id, acc, IVacc, pin, IVpin, keyhash: targetHash }
      })
    } finally {
      // Strings cannot be overwritten in JS; release every plaintext reference promptly.
      for (const row of plaintext) { row.acc = ''; row.pin = '' }
      plaintext.length = 0
    }
    rotationState.step = t('可靠保存目标密文', 'Save target ciphertext reliably')
    session.stage = 'ready'; persist(session)
    await sendAndVerify(ctx, session, newKey)
  })
}
export async function resumeRotation(newKey: string) {
  await run(async ctx => {
    const session = rotationState.session
    if (!session || !session.table1.length || session.restorationRequested || session.stage === 'restored') fail('没有可续传的目标密文。请重新准备或手动恢复备份。', 'No target ciphertext is available to resume. Prepare again or restore the backup manually.')
    if (requireSavedKey(newKey) !== session.targetKeyhash) fail('请选择本次轮换的新密钥。', 'Select the new key for this rotation.')
    if (session.lock === 'unknown' && session.stage !== 'verified') fail('锁定状态未确认，请手动恢复或结束准备。', 'The lock state is unconfirmed. Restore manually or end preparation.')
    // Retry an unsuccessful durable save before any further network operation.
    persist(session)
    await sendAndVerify(ctx, session, newKey)
  })
}
export async function unlockRotation() {
  await run(async ctx => {
    const session = rotationState.session
    if (!session) fail('没有可靠的轮换快照，不能直接解锁。请先手动恢复备份。', 'No reliable rotation snapshot is available. Restore the backup manually before unlocking.')
    if (session.restorationRequested) fail('恢复结果尚需核对，请点击手动恢复完成核对和解锁。', 'Restoration needs verification. Use manual restore to finish verification and unlocking.')
    if (session.sent) {
      if ((await reconcile(ctx, session)).length) fail('存在未完成的批次，不能直接解锁。请继续核对或手动恢复。', 'Unfinished batches prevent unlocking. Continue verification or restore manually.')
      // Successful completion also needs the saved new key; do not discard the journal.
      fail('全部记录已到目标版本，请填写新密钥并点击继续核对，以完成解锁和激活。', 'All records reached the target version. Enter the new key and continue verification to unlock and activate it.')
    }
    if (await ctx.step(() => setRotationLockAPI(false), t('结束准备并解除锁定', 'End preparation and unlock'))) fail('服务器未确认解锁。', 'The server did not confirm unlocking.')
    clearSession()
    rotationState.phase = 'idle'
    rotationState.notice = t('准备已结束，服务器已解锁；原数据和备份保留。', 'Preparation ended and the server is unlocked. Original data and backup are preserved.')
  })
}
export async function restoreRotation(oldKey: string) {
  await run(async ctx => {
    const oldHash = requireSavedKey(oldKey)
    const previous = rotationState.session
    if (previous?.oldKeyhash && previous.oldKeyhash !== oldHash) fail('请选择本次轮换保留的旧密钥。', 'Select the old key retained for this rotation.')
    rotationState.phase = 'restoring'
    const session = previous ?? blankSession()
    session.oldKeyhash = oldHash
    session.restorationRequested = true
    persist(session)
    if (session.stage !== 'restored') {
      await ctx.step(restoreAccountBackupAPI, t('手动恢复完整备份', 'Restore the complete backup manually'))
      session.stage = 'restored'; persist(session)
    }
    // Restoration must also work for original legacy records with null IVs. Verify
    // complete backup equality through the server rather than guessing their IVs.
    if (!await ctx.step(checkAccountBackupAPI, t('核对恢复后的完整备份内容', 'Verify the complete restored backup contents'))) fail('恢复后的完整数据与备份不一致，尚未解锁。请检查服务器后重试。', 'Restored data does not completely match the backup. The server remains locked; check it and retry.')
    ctx.activate(oldKey)
    if (await ctx.step(() => setRotationLockAPI(false), t('恢复核对后解除锁定', 'Unlock after restoration verification'))) fail('旧数据已恢复，但服务器尚未确认解锁。请重试恢复核对。', 'Old data is restored, but unlocking is unconfirmed. Retry restoration verification.')
    session.lock = 'unlocked'; persist(session)
    discardOldAccountCache()
    clearSession()
    rotationState.phase = 'completed'
    rotationState.notice = t('备份已手动恢复并核对，旧密钥已激活，服务器已解锁。', 'The backup was manually restored and verified. The old key is active and the server is unlocked.')
  })
}
