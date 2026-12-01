<template>
  <section class="workspace-page">
    <PageHeader title="新增账号" description="填写账号信息，可按分类管理。">
      <template #actions>
        <RouterLink to="/Browse" custom v-slot="{ href, navigate }">
          <n-button tag="a" :href="href" secondary @click="navigate">
            <template #icon><ArrowLeft :size="16" /></template>
            返回账号库
          </n-button>
        </RouterLink>
      </template>
    </PageHeader>

    <n-card class="content-card account-form-card">
      <n-form label-placement="top" :disabled="submitting" @submit.prevent="handleSubmit">
        <AccountFields
          v-model:web="form.web"
          v-model:acc="form.acc"
          v-model:pin="form.pin"
          v-model:description="form.description"
          v-model:classify="form.classify"
        >
          <template #passwordTools>
            <div class="generator">
              <span id="password-generator-label"><KeyRound :size="15" aria-hidden="true" /> 生成密码</span>
              <div class="generator-actions" role="group" aria-labelledby="password-generator-label">
                <n-button size="small" secondary @click="fillPin('digits')">10 位数字</n-button>
                <n-button size="small" secondary @click="fillPin('mixed')">10 位混合</n-button>
                <n-button size="small" secondary @click="fillPin('2fa')">2FA 密钥</n-button>
              </div>
            </div>
          </template>
        </AccountFields>

        <div class="section-actions form-footer">
          <n-button @click="handleReset">清空表单</n-button>
          <n-button type="primary" attr-type="submit" :loading="submitting">
            <template #icon><Plus :size="17" /></template>
            保存账号
          </n-button>
        </div>
      </n-form>
    </n-card>
  </section>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { NButton, NCard, NForm, useMessage } from 'naive-ui';
import { ArrowLeft, KeyRound, Plus } from '@lucide/vue';
import AccountFields from '@/components/AccountFields.vue';
import PageHeader from '@/components/PageHeader.vue';
import { addAccountAPI } from '@/api';
import { store } from '@/stores/storeAuth';
import { encrypt } from '@/stores/decode';
import { RouterLink, useRouter } from 'vue-router';

const router = useRouter();
const message = useMessage();
const submitting = ref(false);

const form = reactive({
  web: '',
  acc: '',
  pin: '',
  description: '',
  classify: '',
});

async function handleSubmit() {
  if (submitting.value) return;
  if (!store.aeskey) {
    message.warning('请先在设置中选择 AES 密钥');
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
    message.success('账号已保存');
    handleReset();
    void router.push('/Browse');
  } catch (error) {
    console.error('新增账号失败:', error);
    message.error('新增失败，请检查服务器配置或稍后重试');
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
.account-form-card {
  max-width: 760px;
}

.generator {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px 11px;
}

.generator > span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--pms-muted);
  font-size: 13px;
}

.generator-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.form-footer {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--pms-line);
}
</style>
