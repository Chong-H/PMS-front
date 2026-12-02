<script setup lang="ts">
import { ArrowLeft } from '@lucide/vue'
import { NAlert, NButton } from 'naive-ui'
import { RouterLink } from 'vue-router'
import PageHeader from '@/components/PageHeader.vue'
import { t } from '@/preferences'
</script>

<template>
  <section class="workspace-page notice-page">
    <PageHeader :title="t('安全公告', 'Security notice')">
      <template #actions>
        <RouterLink to="/" custom v-slot="{ href, navigate }">
          <n-button tag="a" :href="href" secondary @click="navigate">
            <template #icon><ArrowLeft :size="17" aria-hidden="true" /></template>
            {{ t('返回首页', 'Back to home') }}
          </n-button>
        </RouterLink>
      </template>
    </PageHeader>

    <n-alert
      type="warning"
      :title="t('在可信设备上使用 PassEPEE', 'Use PassEPEE on a trusted device')"
      :bordered="false"
    >
      {{ t(
        '如果手机已获取 Root 权限，或曾安装来源不明的诈骗、色情或仿冒钓鱼应用，保存在设备上或复制到剪贴板的密码和验证码可能泄露。请谨慎安装应用，避免在可疑设备上使用 PassEPEE。',
        'If your phone is rooted or has ever had scam, pornographic or phishing apps from unknown sources installed, passwords and verification codes saved on the device or copied to the clipboard could be exposed. Install apps carefully and avoid using PassEPEE on devices you do not trust.',
      ) }}
    </n-alert>

    <n-alert type="warning" :title="t('使用说明', 'Usage notice')" :bordered="false">
      {{ t(
        '本应用仅供个人使用。请勿用于正式或涉及资金的场景，使用风险由使用者承担。',
        'This app is for personal use only. Avoid using it for official or financial purposes. Use it at your own risk.',
      ) }}
    </n-alert>
  </section>
</template>

<style scoped>
.notice-page {
  max-width: 790px;
}
</style>
