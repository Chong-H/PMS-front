<script setup lang="ts">
import { t } from '@/preferences'
import { computed, nextTick, ref, useId } from 'vue'
import { ChevronDown, RefreshCw } from '@lucide/vue'
import { NAutoComplete, NButton, NFormItem, NInput, type AutoCompleteInst } from 'naive-ui'
import { useAccDtosStore } from '@/stores/accDtos'
import { dataMode } from '@/dataMode'

defineProps<{
  categoryLoading?: boolean
  ivAcc?: string
  ivPin?: string
  accDisabled?: boolean
  pinDisabled?: boolean
}>()
const emit = defineEmits<{ regenerateIv: [field: 'acc' | 'pin'] }>()
const id = useId()
const accounts = useAccDtosStore()
const categoryInput = ref<AutoCompleteInst>()
const showAllCategories = ref(false)
const web = defineModel<string>('web', { required: true })
const acc = defineModel<string>('acc', { required: true })
const pin = defineModel<string>('pin', { required: true })
const description = defineModel<string>('description', { required: true })
const classify = defineModel<string>('classify', { required: true })
const categoryOptions = computed(() => {
  const term = classify.value.trim().toLocaleLowerCase()
  return showAllCategories.value || !term
    ? accounts.categories
    : accounts.categories.filter(category => category.toLocaleLowerCase().includes(term))
})

function updateCategory(value: string | null) {
  classify.value = value ?? ''
  showAllCategories.value = false
}

function openCategories() {
  categoryInput.value?.blur()
  showAllCategories.value = true
  void nextTick(() => categoryInput.value?.focus())
}
</script>

<template>
  <div class="account-fields">
    <n-form-item :label="t('网站或应用名称', 'Website or app')" :label-props="{ for: id + '-web' }" :show-feedback="false">
      <n-input v-model:value="web" :input-props="{ id: id + '-web' }" :placeholder="t('输入网站或应用名称', 'Enter a website or app name')" />
    </n-form-item>
    <n-form-item :label="t('分类', 'Category')" :label-props="{ for: id + '-category' }" :show-feedback="false">
      <n-auto-complete
        ref="categoryInput"
        :value="classify"
        :options="categoryOptions"
        :get-show="() => true"
        :loading="categoryLoading"
        :input-props="{ id: id + '-category', autocomplete: 'off' }"
        :menu-props="{ 'aria-label': t('已有分类', 'Existing categories') }"
        :placeholder="t('输入新分类或选择已有分类', 'Type a new category or select an existing one')"
        @update:value="updateCategory"
        @blur="showAllCategories = false"
      >
        <template #suffix>
          <button
            v-if="accounts.categories.length"
            type="button"
            class="category-picker"
            :aria-label="t('选择已有分类', 'Choose an existing category')"
            aria-haspopup="listbox"
            @mousedown.prevent
            @click="openCategories"
          ><ChevronDown :size="16" aria-hidden="true" /></button>
        </template>
      </n-auto-complete>
    </n-form-item>
    <n-form-item :label="t('账号', 'Account')" :label-props="{ for: id + '-account' }" :show-feedback="false">
      <n-input
        v-model:value="acc"
        :disabled="accDisabled"
        :input-props="{ id: id + '-account', spellcheck: false }"
        :placeholder="t('输入用户名或邮箱', 'Enter a username or email')"
      />
    </n-form-item>
    <n-form-item :label="t('密码或 2FA 密钥', 'Password or 2FA secret')" :label-props="{ for: id + '-pin' }" :show-feedback="false">
      <n-input
        v-model:value="pin"
        :disabled="pinDisabled"
        type="password"
        show-password-on="click"
        :input-props="{ id: id + '-pin', autocomplete: 'new-password' }"
        :placeholder="t('输入密码或 2FA 密钥', 'Enter a password or 2FA secret')"
      />
    </n-form-item>
    <div v-if="$slots.passwordTools" class="field-wide password-tools">
      <slot name="passwordTools" />
    </div>
    <n-form-item v-if="ivAcc !== undefined" :label="t('账号 IV', 'Account IV')" :label-props="{ for: id + '-iv-acc' }" :show-feedback="false">
      <div class="iv-field">
        <n-input :value="ivAcc" readonly :input-props="{ id: id + '-iv-acc', 'aria-label': t('账号 IV', 'Account IV'), spellcheck: false }" :placeholder="t('未提供 IV', 'No IV provided')" />
        <n-button secondary :disabled="accDisabled" :aria-label="t('重新生成账号 IV', 'Regenerate account IV')" @click="emit('regenerateIv', 'acc')"><template #icon><RefreshCw :size="15" /></template>{{ t('重新生成', 'Regenerate') }}</n-button>
        <small>{{ accDisabled ? t('当前密钥无法解密账号，不能修改此字段。', 'The current key cannot decrypt the account; this field cannot be changed.') : t('自动随机生成；修改账号时会更新，只能通过按钮重新生成。', 'Generated randomly and refreshed when the account changes. Use the button to regenerate.') }}</small>
      </div>
    </n-form-item>
    <n-form-item v-if="ivPin !== undefined" :label="t('密码 IV', 'Password IV')" :label-props="{ for: id + '-iv-pin' }" :show-feedback="false">
      <div class="iv-field">
        <n-input :value="ivPin" readonly :input-props="{ id: id + '-iv-pin', 'aria-label': t('密码 IV', 'Password IV'), spellcheck: false }" :placeholder="t('未提供 IV', 'No IV provided')" />
        <n-button secondary :disabled="pinDisabled" :aria-label="t('重新生成密码 IV', 'Regenerate password IV')" @click="emit('regenerateIv', 'pin')"><template #icon><RefreshCw :size="15" /></template>{{ t('重新生成', 'Regenerate') }}</n-button>
        <small>{{ pinDisabled ? t('当前密钥无法解密密码，不能修改此字段。', 'The current key cannot decrypt the password; this field cannot be changed.') : t('自动随机生成；修改密码时会更新，只能通过按钮重新生成。', 'Generated randomly and refreshed when the password changes. Use the button to regenerate.') }}</small>
      </div>
    </n-form-item>
    <n-form-item
      class="field-wide"
      :label="t('备注', 'Notes')"
      :label-props="{ for: id + '-description' }"
      :show-feedback="false"
    >
      <div class="description-field">
        <n-input
          v-model:value="description"
          type="textarea"
          :autosize="{ minRows: 2 }"
          :input-props="{ id: id + '-description', 'aria-describedby': id + '-description-hint' }"
          :placeholder="t('添加可用于查询的说明', 'Add a searchable note')"
        />
        <small :id="id + '-description-hint'">{{ dataMode === 'local' ? t('备注随本地账号库一起加密保存。', 'Notes are encrypted with your local vault.') : t('备注以明文保存。', 'Notes are stored as plain text.') }}</small>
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

.category-picker {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--pms-muted);
  cursor: pointer;
}

.category-picker:hover { color: var(--pms-accent); background: var(--pms-subtle); }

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

.iv-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 7px;
  width: 100%;
  min-width: 0;
}

.iv-field small {
  grid-column: 1 / -1;
  color: var(--pms-muted);
  line-height: 1.5;
}

@media (max-width: 650px) {
  .account-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
}
</style>
