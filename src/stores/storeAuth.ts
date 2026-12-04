import { reactive } from "vue";

// 扩展store类型定义，允许字符串值
interface StoreState {
  VFcode: string;
  DECScode: string;
  communicationcode: string;
  pkeyalice: string | null;
  skeyalice: CryptoKey | null;
  pkeybob: string | null;
  aeskey: string | null;       // 当前选中的 AES key
  aesKeyList: string;          // AES 密钥列表 JSON
  backendAuthKey: string;      // 后端鉴权 token
  apiBaseUrl: string;          // 后端 API Base URL
}

export const store = reactive<StoreState>({
  VFcode: "-1",
  DECScode: "9",
  communicationcode: "init",
  pkeyalice: null,
  skeyalice: null,
  pkeybob: null,
  aeskey: null,
  aesKeyList: '',
  backendAuthKey: '',
  apiBaseUrl: '',
});

// Called only after the native startup check has allowed this session.
export function restoreAuthSettings() {
  store.backendAuthKey = localStorage.getItem('PMS_BACKEND_AUTH_KEY') || '';
  store.apiBaseUrl = localStorage.getItem('PMS_API_BASE_URL') || '';
  restoreAesSettings();
}

export function restoreAesSettings() {
  store.aesKeyList = localStorage.getItem('PMS_AESKEY_LIST') || '';
  const selected = localStorage.getItem('PMS_AESKEY_SELECTED');
  try {
    const keys: unknown = JSON.parse(store.aesKeyList || '[]');
    const key = selected !== null && Array.isArray(keys) ? keys[Number(selected)] : null;
    store.aeskey = typeof key === 'string' ? key : null;
  } catch {
    store.aeskey = null;
  }
}
