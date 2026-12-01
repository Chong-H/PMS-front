<template>
  <div class="page-shell">
    <n-card class="card-panel hero-card" bordered>
      <div class="hero-top">
        <div>
          <p class="eyebrow">New Account</p>
          <h2 class="page-title">Add Account</h2>
          <p class="page-subtitle">Create a new credential entry in the vault.</p>
        </div>
      </div>

      <div class="form-grid">
        <n-input v-model:value="form.web" placeholder="Web / App name" />
        <n-input v-model:value="form.acc" placeholder="Account / Username" />
        <n-input v-model:value="form.pin" placeholder="Password" />
        <n-input v-model:value="form.description" placeholder="Description" />
        <n-input v-model:value="form.classify" placeholder="Classify" />
      </div>

      <div class="gen-actions">
        <span class="gen-label">Generate password:</span>
        <n-button size="small" @click="fillPin('2fa')">2FA Secret</n-button>
        <n-button size="small" @click="fillPin('digits')">10 Digits</n-button>
        <n-button size="small" @click="fillPin('mixed')">10 Mixed</n-button>
      </div>

      <div class="form-actions">
        <n-button type="primary" size="large" @click="handleSubmit" :loading="submitting">
          Add Account
        </n-button>
        <n-button size="large" @click="handleReset">Reset</n-button>
      </div>
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { NButton, NCard, NInput } from 'naive-ui';
import { addAccountAPI } from '@/api';
import { store } from '@/stores/storeAuth';
import { encrypt } from '@/stores/decode';
import { useRouter } from 'vue-router';

const router = useRouter();
const submitting = ref(false);

const form = reactive({
  web: '',
  acc: '',
  pin: '',
  description: '',
  classify: '',
});

async function handleSubmit() {
  if (!store.aeskey) {
    alert('未配置 AES 密钥，无法加密');
    return;
  }

  submitting.value = true;
  try {
    // acc / pin 使用纯 AES key 加密后写入后端；description 为明文不加密
    await addAccountAPI({
      web: form.web || null,
      acc: form.acc ? encrypt(form.acc, store.aeskey) : null,
      pin: form.pin ? encrypt(form.pin, store.aeskey) : null,
      description: form.description || null,
      classify: form.classify || null,
    });
    alert('Account added successfully');
    handleReset();
    router.push('/Browse');
  } catch (error) {
    console.error('新增账号失败:', error);
    alert(`Add failed: ${(error as Error).message}`);
  } finally {
    submitting.value = false;
  }
}

// ---- 随机密码生成（使用 crypto.getRandomValues，安全随机） ----
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SYMBOLS = '!@#$%&*';

// 从字符集中均匀取一个随机字符（拒绝采样，避免取模偏差）
function randomChar(charset: string): string {
  const limit = 256 - (256 % charset.length);
  const buf = new Uint8Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return charset[buf[0] % charset.length];
}

function randomString(charset: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += randomChar(charset);
  return out;
}

// 安全洗牌（Fisher-Yates）
function shuffle(chars: string[]): string[] {
  for (let i = chars.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars;
}

// 2FA 初始密钥：32 位 Base32（160 bit，Google Authenticator 等通用）
function gen2faSecret(): string {
  return randomString(BASE32, 32);
}

// 10 位纯数字
function genDigits(): string {
  return randomString(DIGITS, 10);
}

// 10 位混合：保证大写、小写、数字、符号各至少 1 个
function genMixed(): string {
  const all = LOWER + UPPER + DIGITS + SYMBOLS;
  const chars = [randomChar(LOWER), randomChar(UPPER), randomChar(DIGITS), randomChar(SYMBOLS)];
  while (chars.length < 10) chars.push(randomChar(all));
  return shuffle(chars).join('');
}

function fillPin(kind: '2fa' | 'digits' | 'mixed') {
  if (kind === '2fa') form.pin = gen2faSecret();
  else if (kind === 'digits') form.pin = genDigits();
  else form.pin = genMixed();
}

function handleReset() {
  form.web = '';
  form.acc = '';
  form.pin = '';
  form.description = '';
  form.classify = '';
}
</script>

<style scoped>
.hero-card {
  padding: 24px;
}

.hero-top {
  margin-bottom: 20px;
}

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-bottom: 24px;
}

.gen-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 24px;
}

.gen-label {
  font-size: 13px;
  opacity: 0.75;
}

.form-actions {
  display: flex;
  gap: 12px;
}
</style>
