import CryptoJS from 'crypto-js';
import { gcm } from '@noble/ciphers/aes.js';
import { t } from '@/preferences';

const GCM_IV_BYTES = 12;
const GCM_PREFIX = 'gcm:';

/** The exact ciphertext marker alone selects GCM; every unmarked field is CBC. */
export function usesLegacyAccountCipher(ciphertext: string): boolean {
  return !ciphertext.startsWith(GCM_PREFIX);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(t('加密数据的 Base64 格式无效', 'Invalid Base64 encryption data.'));
  }
  const bytes = Uint8Array.from(atob(value), character => character.charCodeAt(0));
  if (toBase64(bytes) !== value) {
    throw new Error(t('加密数据的 Base64 格式无效', 'Invalid Base64 encryption data.'));
  }
  return bytes;
}

function toWordArray(bytes: Uint8Array): CryptoJS.lib.WordArray {
  const words: number[] = [];
  for (let index = 0; index < bytes.length; index++) {
    words[index >>> 2] = (words[index >>> 2] ?? 0) | (bytes[index] << (24 - (index % 4) * 8));
  }
  return CryptoJS.lib.WordArray.create(words, bytes.length);
}

function gcmIv(value: string): Uint8Array {
  const bytes = /^[a-fA-F0-9]{24}$/.test(value)
    ? Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16))
    : fromBase64(value);
  if (bytes.length !== GCM_IV_BYTES) {
    throw new Error(t('AES-GCM IV 必须是 12 字节的 Base64 或 Hex 编码', 'AES-GCM IV must encode 12 bytes as Base64 or hex.'));
  }
  return bytes;
}

function requireIv(value?: string | null): string {
  if (typeof value !== 'string' || !value.length) {
    throw new Error(t('加密数据必须提供 IV', 'An explicit IV is required for encryption data.'));
  }
  return value;
}

function cbcIv(value: string): Uint8Array {
  // A 16-byte UTF-8 IV is raw text even when those characters are also Base64.
  const raw = new TextEncoder().encode(value);
  if (raw.length === 16) return raw;
  const bytes = /^[a-fA-F0-9]{32}$/.test(value)
    ? Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16))
    : fromBase64(value);
  if (bytes.length !== 16) {
    throw new Error(t('AES-CBC IV 必须是 16 个 UTF-8 字节，或对应的 Base64／Hex 编码', 'AES-CBC IV must be 16 UTF-8 bytes or their Base64/hex encoding.'));
  }
  return bytes;
}

function aesKey(secretKey: string): Uint8Array {
  // Keep the existing raw UTF-8 key contract; do not reinterpret a key as Base64.
  const key = new TextEncoder().encode(secretKey);
  if (![16, 24, 32].includes(key.length)) {
    key.fill(0);
    throw new Error(t('AES 密钥必须是 16、24 或 32 个 UTF-8 字节，请在设置中选择有效密钥', 'AES requires a key of 16, 24, or 32 UTF-8 bytes. Select a valid key in Settings.'));
  }
  return key;
}

/** SHA-256 of the exact effective raw UTF-8 AES key bytes, never its encoding. */
export function hashAesKey(secretKey: string): string {
  const bytes = aesKey(secretKey);
  const words = toWordArray(bytes);
  try {
    return CryptoJS.SHA256(words).toString(CryptoJS.enc.Hex);
  } finally {
    bytes.fill(0);
    words.words.fill(0);
    words.sigBytes = 0;
  }
}

/**
 * Generate an AES key using the existing raw UTF-8 key contract. Every selected
 * character is one byte; the 64-character alphabet needs no biased modulo.
 * The result stays in memory until the caller explicitly saves it.
 */
export function generateRotationKey(oldKey: string, byteLength: 16 | 24 | 32 = 32): string {
  if (![16, 24, 32].includes(byteLength)) {
    throw new Error(t('AES 密钥长度必须为 16、24 或 32 字节', 'AES key length must be 16, 24, or 32 bytes.'));
  }
  const oldHash = hashAesKey(oldKey);
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error(t('当前环境无法安全生成随机密钥', 'Secure key generation is unavailable in this environment.'));
  }
  const bytes = new Uint8Array(byteLength);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  try {
    for (let attempt = 0; attempt < 16; attempt++) {
      globalThis.crypto.getRandomValues(bytes);
      const key = Array.from(bytes, byte => alphabet[byte & 63]).join('');
      if (hashAesKey(key) !== oldHash) return key;
    }
    throw new Error(t('无法生成与旧密钥不同的新密钥，请重试', 'Could not generate a different AES key. Try again.'));
  } finally {
    bytes.fill(0);
  }
}

/** A fresh, cryptographically random 96-bit AES-GCM IV, encoded as Base64. */
export function generateIV(): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error(t('当前环境无法安全生成随机 IV', 'Secure IV generation is unavailable in this environment.'));
  }
  return toBase64(globalThis.crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES)));
}

/**
 * gcm:Base64(ciphertext || 16-byte tag) selects GCM; unmarked Base64 selects CBC.
 * Both formats require their stored IV. No default IV or algorithm fallback exists.
 */
export function decrypt(encryptedData: string, secretKey: string, iv?: string | null): string | null {
  const explicitIv = requireIv(iv);
  const key = aesKey(secretKey);
  try {
    if (!usesLegacyAccountCipher(encryptedData)) {
      const plaintext = gcm(key, gcmIv(explicitIv)).decrypt(fromBase64(encryptedData.slice(GCM_PREFIX.length)));
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
      } finally {
        plaintext.fill(0);
      }
    }

    const ciphertext = fromBase64(encryptedData);
    if (!ciphertext.length || ciphertext.length % 16 !== 0) {
      throw new Error(t('AES-CBC 密文长度无效', 'Invalid AES-CBC ciphertext length.'));
    }
    const keyWords = toWordArray(key);
    const decrypted = CryptoJS.AES.decrypt(
      CryptoJS.lib.CipherParams.create({ ciphertext: toWordArray(ciphertext) }),
      keyWords,
      { iv: toWordArray(cbcIv(explicitIv)), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.NoPadding },
    );
    const plaintext = new Uint8Array(decrypted.sigBytes);
    try {
      for (let index = 0; index < plaintext.length; index++) {
        plaintext[index] = (decrypted.words[index >>> 2] >>> (24 - (index % 4) * 8)) & 0xff;
      }
      const padding = plaintext[plaintext.length - 1];
      if (padding < 1 || padding > 16 || !plaintext.subarray(plaintext.length - padding).every(byte => byte === padding)) {
        throw new Error(t('AES-CBC 密文填充无效，无法解密', 'Invalid AES-CBC ciphertext padding.'));
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(plaintext.subarray(0, plaintext.length - padding));
    } finally {
      plaintext.fill(0);
      decrypted.words.fill(0);
      decrypted.sigBytes = 0;
      keyWords.words.fill(0);
      keyWords.sigBytes = 0;
    }
  } finally {
    key.fill(0);
  }
}

/**
 * 根据 classify 和 base key 派生实际 AES 密钥
 * 对应后端 C# GenerateKey 逻辑：
 *   1. 去掉 classify 中的中文字符
 *   2. 将剩余字母数字逐字节替换到 key 的对应位置
 */
export function generateKey(classify: string | null | undefined, baseKey: string): string {
  if (!classify || !baseKey) return baseKey;
  const filtered = classify.trim().replace(/[\u4e00-\u9fa5]/g, '');
  const keyBytes: number[] = [];
  for (let i = 0; i < baseKey.length; i++) {
    keyBytes.push(baseKey.charCodeAt(i));
  }
  for (let i = 0; i < filtered.length && i < keyBytes.length; i++) {
    const ch = filtered[i];
    if (/[a-zA-Z0-9]/.test(ch)) {
      keyBytes[i] = ch.charCodeAt(0);
    }
  }
  return String.fromCharCode(...keyBytes);
}

/**
 * Encrypt a field with its fresh IV as gcm:Base64(ciphertext || 16-byte GCM tag).
 * Every new write is GCM and requires an explicitly supplied IV.
 */
export function encrypt(plaintext: string, secretKey: string, iv?: string | null): string {
  const explicitIv = requireIv(iv);
  const key = aesKey(secretKey);
  const bytes = new TextEncoder().encode(plaintext);
  try {
    return GCM_PREFIX + toBase64(gcm(key, gcmIv(explicitIv)).encrypt(bytes));
  } finally {
    key.fill(0);
    bytes.fill(0);
  }
}

/** Standard Base64(ciphertext || 16-byte tag) required by the rotation API. */
export function encryptRotationField(plaintext: string, secretKey: string, iv: string): string {
  return encrypt(plaintext, secretKey, iv).slice(GCM_PREFIX.length);
}

/** Explicit GCM reader for the unmarked, standard-Base64 rotation format. */
export function decryptRotationField(ciphertext: string, secretKey: string, iv?: string | null): string {
  return decrypt(GCM_PREFIX + ciphertext, secretKey, iv)!;
}

/**
 * A valid keyhash identifies the new standard-Base64 GCM record format.
 * Existing gcm:-marked records and hashless CBC records retain their rules,
 * including rejection of missing IVs. Never guess an algorithm after failure.
 */
export function decryptAccountField(
  ciphertext: string,
  secretKey: string,
  iv?: string | null,
  keyhash?: string | null,
): string | null {
  if (!usesLegacyAccountCipher(ciphertext) || keyhash == null) {
    return decrypt(ciphertext, secretKey, iv);
  }
  if (!/^[0-9a-f]{64}$/.test(keyhash)) {
    throw new Error(t('账号密钥 hash 格式无效', 'Invalid account key hash.'));
  }
  return decryptRotationField(ciphertext, secretKey, iv);
}
