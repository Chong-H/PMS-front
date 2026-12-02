import axios from 'axios';
import type { AccountDto } from './pojo/AccountDto';
import { store } from '@/stores/storeAuth';
import { t } from '@/preferences';

type ApiResponse<T> = {
  success: boolean;
  message: string;
  data?: T;
  error?: string;
};

async function request<T>(method: 'get' | 'post', url: string, data?: unknown) {
  const baseUrl = store.apiBaseUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error(t('请先在设置中保存服务器地址', 'Save a server address in Settings first.'));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const token = store.backendAuthKey;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await axios.request<T>({
    method,
    url: `${baseUrl}${url}`,
    data,
    headers,
    timeout: 10000,
  });

  return response.data;
}

export async function healthCheck() {
  return request<{ status: string; service: string; timestamp: string }>('get', '/api/health');
}

export async function getAllAccAPI(): Promise<AccountDto[]> {
  const response = await request<ApiResponse<AccountDto[]>>('get', '/controller/list');
  if (!response.success) {
    throw new Error(response.error || response.message || t('获取账号列表失败', 'Could not load accounts.'));
  }

  return response.data ?? [];
}

export async function addAccountAPI(payload: Partial<AccountDto>): Promise<number> {
  const response = await request<ApiResponse<{ id: number }>>('post', '/controller/add', payload);
  if (!response.success) {
    throw new Error(response.error || response.message || t('新增账号失败', 'Could not add the account.'));
  }

  return response.data?.id ?? 0;
}

export async function deleteAccountAPI(id: number): Promise<void> {
  const response = await request<ApiResponse<unknown>>('post', '/controller/delete', { id });
  if (!response.success) {
    throw new Error(response.error || response.message || t('删除账号失败', 'Could not delete the account.'));
  }
}

export async function updateAccountAPI(payload: Partial<AccountDto>): Promise<void> {
  const response = await request<ApiResponse<unknown>>('post', '/controller/update', payload);
  if (!response.success) {
    throw new Error(response.error || response.message || t('更新账号失败', 'Could not update the account.'));
  }
}

export async function rotateAccountsAPI(items: Array<{ id: number; acc: string; pin: string }>): Promise<void> {
  const response = await request<ApiResponse<unknown>>('post', '/controller/rotate', { items });
  if (!response.success) {
    throw new Error(response.error || response.message || t('轮转失败', 'Could not rotate keys.'));
  }
}

const CACHE_KEY = 'PMS_CACHED_ACCOUNTS';

export function saveAccountsToCache(accounts: AccountDto[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(accounts));
  } catch {
    console.warn('Failed to cache accounts in localStorage');
  }
}

export function loadAccountsFromCache(): AccountDto[] | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AccountDto[];
  } catch {
    return null;
  }
}
