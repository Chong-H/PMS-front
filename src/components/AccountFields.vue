<script setup lang="ts">
import { useId } from 'vue'
import { NFormItem, NInput } from 'naive-ui'

const id = useId()
const web = defineModel<string>('web', { required: true })
const acc = defineModel<string>('acc', { required: true })
const pin = defineModel<string>('pin', { required: true })
const description = defineModel<string>('description', { required: true })
const classify = defineModel<string>('classify', { required: true })
</script>

<template>
  <div class="account-fields">
    <n-form-item label="网站或应用名称" :label-props="{ for: id + '-web' }" :show-feedback="false">
      <n-input v-model:value="web" :input-props="{ id: id + '-web' }" placeholder="输入网站或应用名称" />
    </n-form-item>
    <n-form-item label="分类" :label-props="{ for: id + '-category' }" :show-feedback="false">
      <n-input v-model:value="classify" :input-props="{ id: id + '-category' }" placeholder="例如 工作、个人、2FA" />
    </n-form-item>
    <n-form-item label="账号" :label-props="{ for: id + '-account' }" :show-feedback="false">
      <n-input
        v-model:value="acc"
        :input-props="{ id: id + '-account', spellcheck: false }"
        placeholder="输入用户名或邮箱"
      />
    </n-form-item>
    <n-form-item label="密码或 2FA 密钥" :label-props="{ for: id + '-pin' }" :show-feedback="false">
      <n-input
        v-model:value="pin"
        type="password"
        show-password-on="click"
        :input-props="{ id: id + '-pin', autocomplete: 'new-password' }"
        placeholder="输入密码或 2FA 密钥"
      />
    </n-form-item>
    <div v-if="$slots.passwordTools" class="field-wide password-tools">
      <slot name="passwordTools" />
    </div>
    <n-form-item
      class="field-wide"
      label="备注"
      :label-props="{ for: id + '-description' }"
      :show-feedback="false"
    >
      <div class="description-field">
        <n-input
          v-model:value="description"
          type="textarea"
          :autosize="{ minRows: 2 }"
          :input-props="{ id: id + '-description', 'aria-describedby': id + '-description-hint' }"
          placeholder="添加可用于查询的说明"
        />
        <small :id="id + '-description-hint'">备注以明文保存。</small>
      </div>
    </n-form-item>
  </div>
</template>

<style scoped>
.account-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.field-wide {
  grid-column: 1 / -1;
}

.password-tools {
  margin-top: -4px;
}

.description-field {
  display: grid;
  gap: 5px;
  width: 100%;
  min-width: 0;
}

.description-field small {
  color: var(--pms-muted);
}

@media (max-width: 650px) {
  .account-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
}
</style>
