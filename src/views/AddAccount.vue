<template>
  <section class="workspace-page">
    <PageHeader :title="t('新增账号', 'Add account')" :description="t('填写账号信息，可按分类管理。', 'Enter account details and choose a category.')">
      <template #actions>
        <RouterLink to="/Browse" custom v-slot="{ href, navigate }">
          <n-button tag="a" :href="href" secondary @click="navigate">
            <template #icon><ArrowLeft :size="16" /></template>
            {{ t('返回账号库', 'Back to vault') }}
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
          :category-loading="categoryLoading"
          :iv-acc="form.IVacc"
          :iv-pin="form.IVpin"
          @regenerate-iv="regenerateIv"
        >
          <template #passwordTools>
            <div class="generator">
              <span id="password-generator-label"><KeyRound :size="15" aria-hidden="true" /> {{ t('生成密码', 'Generate password') }}</span>
              <div class="generator-actions" role="group" aria-labelledby="password-generator-label">
                <n-button size="small" secondary @click="fillPin('digits')">{{ t('10 位数字', '10 digits') }}</n-button>
                <n-button size="small" secondary @click="fillPin('mixed')">{{ t('10 位混合', '10 characters') }}</n-button>
                <n-button size="small" secondary @click="fillPin('2fa')">{{ t('2FA 密钥', '2FA secret') }}</n-button>
              </div>
            </div>
          </template>
        </AccountFields>

        <div class="section-actions form-footer">
          <n-button @click="handleReset">{{ t('清空表单', 'Clear form') }}</n-button>
          <n-button type="primary" attr-type="submit" :loading="submitting">
            <template #icon><Plus :size="17" /></template>
            {{ t('保存账号', 'Save account') }}
          </n-button>
        </div>
      </n-form>
    </n-card>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/preferences'
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { NButton, NCard, NForm, useMessage } from 'naive-ui';
import { ArrowLeft, KeyRound, Plus } from '@lucide/vue';
import AccountFields from '@/components/AccountFields.vue';
import PageHeader from '@/components/PageHeader.vue';
import { addAccountAPI, getAllAccAPI } from '@/api';
import { useAccDtosStore } from '@/stores/accDtos';
import { accountEncryptionKey, canReadAccounts, dataMode, dataSourceRevision } from '@/dataMode';
import { encrypt, encryptRotationField, generateIV, hashAesKey } from '@/stores/decode';
import { RouterLink, useRouter } from 'vue-router';

const router = useRouter();
const message = useMessage();
const accounts = useAccDtosStore();
const submitting = ref(false);
const categoryLoading = ref(false);
const hasCachedAccounts = accounts.accDtos.length > 0 || accounts.restoreCache();
let mounted = true;

onMounted(async () => {
  if (hasCachedAccounts || !canReadAccounts.value) return;
  categoryLoading.value = true;
  try {
    const freshAccounts = await getAllAccAPI();
    if (mounted && !accounts.accDtos.length) accounts.replaceAccounts(freshAccounts);
  } catch {
    // Typing a new category remains available when existing accounts cannot load.
  } finally {
    if (mounted) categoryLoading.value = false;
  }
});
onBeforeUnmount(() => { mounted = false; });

const form = reactive({
  web: '',
  acc: '',
  pin: '',
  description: '',
  classify: '',
  IVacc: createIv(),
  IVpin: createIv(),
});

function createIv(): string {
  try {
    return generateIV();
  } catch (error) {
    message.error(error instanceof Error ? error.message : t('无法生成随机 IV', 'Could not generate a random IV'));
    return '';
  }
}

function regenerateIv(field: 'acc' | 'pin') {
  if (submitting.value) return;
  form[field === 'acc' ? 'IVacc' : 'IVpin'] = createIv();
}

watch(() => form.acc, () => regenerateIv('acc'), { flush: 'sync' });
watch(() => form.pin, () => regenerateIv('pin'), { flush: 'sync' });

async function handleSubmit() {
  if (submitting.value) return;
  if (!accountEncryptionKey.value) {
    message.warning(t('请先在设置中选择 AES 密钥', 'Select an AES key in Settings first'));
    return;
  }

  submitting.value = true;
  const revision = dataSourceRevision.value;
  let encrypting = true;
  try {
    const key = accountEncryptionKey.value;
    const encryptField = dataMode.value === 'remote' ? encryptRotationField : encrypt;
    // Local mode also encrypts all fields together before persisting the vault.
    const entry = {
      web: form.web || null,
      acc: encryptField(form.acc, key, form.IVacc),
      pin: encryptField(form.pin, key, form.IVpin),
      IVacc: form.IVacc,
      IVpin: form.IVpin,
      description: form.description || null,
      classify: form.classify || null,
      ...(dataMode.value === 'remote' ? { keyhash: hashAesKey(key) } : {}),
    };
    encrypting = false;
    const id = await addAccountAPI(entry);
    if (!mounted || revision !== dataSourceRevision.value) return;
    if (id > 0 && (accounts.accDtos.length > 0 || accounts.restoreCache())) {
      accounts.replaceAccounts([...accounts.accDtos.filter(account => account.id !== id), { ...entry, id }]);
    }
    message.success(t('账号已保存', 'Account saved'));
    handleReset();
    void router.push('/Browse');
  } catch (error) {
    message.error((encrypting || dataMode.value === 'local') && error instanceof Error ? error.message : t('新增失败，请检查服务器配置或稍后重试', 'Could not save the account. Check your server settings and try again.'));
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
  if (kind === '2fa') {
    form.pin = gen2faSecret();
    if (!form.classify.trim()) form.classify = '2FA';
  } else if (kind === 'digits') form.pin = genDigits();
  else form.pin = genMixed();
}

function handleReset() {
  form.web = '';
  form.acc = '';
  form.pin = '';
  form.description = '';
  form.classify = '';
  form.IVacc = createIv();
  form.IVpin = createIv();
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
