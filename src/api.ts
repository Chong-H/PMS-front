import axios from 'axios';
import { watch } from 'vue';
import type { AccountDto } from './pojo/AccountDto';
import { store } from '@/stores/storeAuth';
import { t } from '@/preferences';
import { assertDataSource, dataMode, dataSourceRevision } from '@/dataMode';
import { remoteRotationBlocksWrites } from '@/lib/rotationGuard';
import { ApiRequestError } from '@/lib/apiError';
import {
  addLocalAccount, deleteLocalAccount, listLocalAccounts, localVaultUnlocked,
  rotateLocalAccounts, updateLocalAccount,
  type AccountRotation,
} from '@/lib/localVault';

type ApiResponse<T> = {
  success: boolean;
  message: string;
  data?: T;
  error?: string;
};

function backendReason(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const body = data as Record<string, unknown>;
  // Never display arbitrary HTML, Axios configs, or request/response objects.
  if (body.success !== false) return null;
  const raw = typeof body.error === 'string' && body.error.trim() ? body.error : body.message;
  if (typeof raw !== 'string' || !raw.trim() || /<\/?(?:html|script|body)\b/i.test(raw)) return null;
  let reason = raw;
  const credentials = [store.backendAuthKey, store.aeskey];
  try {
    const keys: unknown = JSON.parse(store.aesKeyList || '[]');
    if (Array.isArray(keys)) credentials.push(...keys.filter((key): key is string => typeof key === 'string'));
  } catch { /* Invalid local key lists are not part of an error report. */ }
  for (const credential of credentials) {
    if (credential) reason = reason.split(credential).join('[redacted]');
  }
  return reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 1000);
}

function responseFailure(response: ApiResponse<unknown>, endpoint: string, fallback: string): never {
  throw new ApiRequestError(`${endpoint}：${backendReason(response) || fallback}`, endpoint, 'response');
}

/** Formal rotations submit the entire ciphertext/IV/hash group. */
export type RemoteAccountRotation = {
  id: number;
  acc: string;
  IVacc: string;
  pin: string;
  IVpin: string;
  keyhash: string;
};

const activeRemoteRequests = new Set<AbortController>();
watch(dataSourceRevision, () => {
  for (const controller of activeRemoteRequests) controller.abort();
  activeRemoteRequests.clear();
}, { flush: 'sync' });

async function localRequest<T>(operation: () => T | Promise<T>): Promise<T> {
  const revision = dataSourceRevision.value;
  const result = await operation();
  assertDataSource(revision);
  return result;
}

async function request<T>(method: 'get' | 'post', url: string, data?: unknown) {
  if (dataMode.value === 'local') {
    throw new Error(t('本地模式不连接服务器', 'Local mode does not connect to a server.'));
  }
  if (remoteRotationBlocksWrites.value && ['/controller/add', '/controller/update', '/controller/delete'].includes(url)) {
    throw new Error(t('密钥轮转尚未结束，请先继续轮转或手动恢复备份。', 'Key rotation is unfinished. Resume it or manually restore the backup first.'));
  }
  const revision = dataSourceRevision.value;
  const baseUrl = store.apiBaseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error(t('请先在设置中保存服务器地址', 'Save a server address in Settings first.'));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const token = store.backendAuthKey;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  activeRemoteRequests.add(controller);
  try {
    const response = await axios.request<T>({
      method,
      url: `${baseUrl}${url}`,
      data,
      headers,
      timeout: 10000,
      signal: controller.signal,
    });
    assertDataSource(revision);
    return response.data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    const status = error.response?.status;
    if (status !== undefined) {
      const reason = backendReason(error.response?.data) || t('服务器拒绝或未能完成此请求', 'The server rejected or could not complete this request.');
      throw new ApiRequestError(`HTTP ${status} ${url}：${reason}`, url, 'http', status);
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      throw new ApiRequestError(`${url}：${t('请求超时，服务器执行结果尚未确认', 'The request timed out; its server result is unconfirmed.')}`, url, 'timeout');
    }
    if (error.code === 'ERR_CANCELED') {
      throw new ApiRequestError(`${url}：${t('请求已取消，服务器执行结果尚未确认', 'The request was canceled; its server result is unconfirmed.')}`, url, 'canceled');
    }
    throw new ApiRequestError(`${url}：${t('未收到可读取的服务器响应，请检查网络、代理或跨域配置', 'No readable server response was received. Check the network, proxy, or CORS configuration.')}`, url, 'network');
  } finally {
    activeRemoteRequests.delete(controller);
  }
}

export async function healthCheck() {
  return request<{ status: string; service: string; timestamp: string }>('get', '/api/health');
}

export async function getAllAccAPI(): Promise<AccountDto[]> {
  if (dataMode.value === 'local') return localRequest(listLocalAccounts);
  const response = await request<ApiResponse<AccountDto[]>>('get', '/controller/list');
  if (!response.success) {
    responseFailure(response, '/controller/list', t('获取账号列表失败', 'Could not load accounts.'));
  }

  if (!Array.isArray(response.data)) {
    throw new ApiRequestError(t('/controller/list：服务器未返回有效账号列表', '/controller/list: The server did not return a valid account list.'), '/controller/list', 'response');
  }
  return response.data;
}

export async function addAccountAPI(payload: Partial<AccountDto>): Promise<number> {
  if (dataMode.value === 'local') return localRequest(() => addLocalAccount(payload));
  const response = await request<ApiResponse<{ id: number }>>('post', '/controller/add', payload);
  if (!response.success) {
    throw new Error(response.error || response.message || t('新增账号失败', 'Could not add the account.'));
  }

  return response.data?.id ?? 0;
}

export async function deleteAccountAPI(id: number): Promise<void> {
  if (dataMode.value === 'local') return localRequest(() => deleteLocalAccount(id));
  const response = await request<ApiResponse<unknown>>('post', '/controller/delete', { id });
  if (!response.success) {
    throw new Error(response.error || response.message || t('删除账号失败', 'Could not delete the account.'));
  }
}

export async function updateAccountAPI(payload: Partial<AccountDto>): Promise<void> {
  if (dataMode.value === 'local') return localRequest(() => updateLocalAccount(payload));
  const response = await request<ApiResponse<unknown>>('post', '/controller/update', payload);
  if (!response.success) {
    throw new Error(response.error || response.message || t('更新账号失败', 'Could not update the account.'));
  }
}

export async function rotateAccountsAPI(items: (AccountRotation & { keyhash?: string | null })[]): Promise<void> {
  if (dataMode.value === 'local') return localRequest(() => rotateLocalAccounts(items));
  const response = await request<ApiResponse<unknown>>('post', '/controller/rotate', { items });
  if (!response.success) {
    responseFailure(response, '/controller/rotate', t('轮转失败', 'Could not rotate keys.'));
  }
}

async function rotationManagementRequest<T>(path: string, payload: unknown, fallback: string): Promise<T | undefined> {
  const response = await request<ApiResponse<T>>('post', `/controller/${path}`, payload);
  if (!response.success) responseFailure(response, `/controller/${path}`, fallback);
  return response.data;
}

/** Explicit user action only; never called automatically by the rotation flow. */
export async function backupAccountsAPI(): Promise<void> {
  await rotationManagementRequest('bakupto', {}, t('备份失败', 'Could not back up accounts.'));
}

export async function checkAccountBackupAPI(): Promise<boolean> {
  const data = await rotationManagementRequest<{ same: boolean }>('checkbackup', {}, t('备份检查失败', 'Could not check the backup.'));
  if (!data || typeof data.same !== 'boolean') {
    throw new ApiRequestError(t('/controller/checkbackup：服务器未返回有效备份检查结果', '/controller/checkbackup: The server did not return a valid backup check result.'), '/controller/checkbackup', 'response');
  }
  return data.same;
}

export async function setRotationLockAPI(locked: boolean): Promise<boolean> {
  const data = await rotationManagementRequest<{ locked: boolean }>('rotatelock', { locked }, t('轮转锁操作失败', 'Could not change the rotation lock.'));
  if (!data || typeof data.locked !== 'boolean' || data.locked !== locked) {
    throw new ApiRequestError(t('/controller/rotatelock：服务器未确认轮转锁状态', '/controller/rotatelock: The server did not confirm the requested rotation lock state.'), '/controller/rotatelock', 'response');
  }
  return data.locked;
}

/** Explicit user action only; recovery must never happen as an error fallback. */
export async function restoreAccountBackupAPI(): Promise<void> {
  await rotationManagementRequest('bakupfrom', {}, t('恢复备份失败', 'Could not restore the backup.'));
}

const CACHE_KEY = 'PMS_CACHED_ACCOUNTS';

export function saveAccountsToCache(accounts: AccountDto[]): void {
  // Local changes have already been committed to the encrypted vault by the API.
  // Never put local records or metadata in the legacy remote cache.
  if (dataMode.value === 'local') return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(accounts));
  } catch {
    console.warn('Failed to cache accounts in localStorage');
  }
}

export function loadAccountsFromCache(): AccountDto[] | null {
  if (dataMode.value === 'local') return localVaultUnlocked.value ? listLocalAccounts() : null;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AccountDto[];
  } catch {
    return null;
  }
}
