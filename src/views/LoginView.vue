<template>
  <section class="workspace-page login-view">
    <PageHeader title="登录" description="输入验证码和所使用的加密算法。" />
    <n-card class="content-card">
      <n-form label-placement="top" @submit.prevent="handleVerify">
        <div class="login-fields">
          <n-form-item label="验证码" :label-props="{ for: 'login-code' }" :show-feedback="false">
            <n-input
              v-model:value="inputValue"
              :input-props="{ id: 'login-code', autocomplete: 'one-time-code' }"
              placeholder="输入验证码"
            />
          </n-form-item>
          <n-form-item label="加密算法" :label-props="{ for: 'login-algorithm' }" :show-feedback="false">
            <n-input
              v-model:value="DecodeSignal"
              :input-props="{ id: 'login-algorithm', spellcheck: false }"
              placeholder="输入加密算法"
            />
          </n-form-item>
        </div>
        <div class="section-actions login-actions">
          <n-button type="primary" attr-type="submit">提交</n-button>
        </div>
      </n-form>
    </n-card>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { NButton, NCard, NForm, NFormItem, NInput, useMessage } from 'naive-ui';
import PageHeader from '@/components/PageHeader.vue';
import { store } from '@/stores/storeAuth';

const message = useMessage();
const inputValue = ref('');
const DecodeSignal = ref('');

function handleVerify() {
  store.VFcode = inputValue.value;
  store.DECScode = DecodeSignal.value === 'aes' ? 'SKeySKeySKeySKey' : 'SKeiSKeiSKeiSKei';
  message.success('已提交');
}
</script>

<style scoped>
.login-view {
  max-width: 480px;
  margin-inline: auto;
}

.login-fields {
  display: grid;
  gap: 15px;
}

.login-actions {
  margin-top: 18px;
}
</style>
