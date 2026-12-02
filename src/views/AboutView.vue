<script setup lang="ts">
import { ShieldCheck } from '@lucide/vue'
import { NCard, NTag } from 'naive-ui'
import PageHeader from '@/components/PageHeader.vue'
import { t } from '@/preferences'
import appConfig from '../../src-tauri/tauri.conf.json'
</script>

<template>
  <section class="workspace-page">
    <PageHeader :title="t(`关于 ${appConfig.productName}`, `About ${appConfig.productName}`)" />

    <n-card class="content-card about-card">
      <div class="app-details">
        <span class="about-icon"><ShieldCheck :size="29" :stroke-width="1.8" aria-hidden="true" /></span>
        <div>
          <h2>{{ appConfig.productName }}</h2>
          <p>{{ t(
            '账号、密码和双重验证码管理工具，支持 Windows 和 Android。',
            'Manage accounts, passwords and two-factor codes on Windows and Android.',
          ) }}</p>
        </div>
        <n-tag round :bordered="false" type="info">v{{ appConfig.version }}</n-tag>
      </div>
    </n-card>
  </section>
</template>

<style scoped>
.about-card {
  max-width: 700px;
}

.app-details {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
}

.about-icon {
  display: grid;
  width: 53px;
  height: 53px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 14px;
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}

.app-details > div {
  flex: 1 1 190px;
  min-width: 0;
}

h2 {
  margin: 0;
  color: var(--pms-text);
  font-size: 21px;
  font-weight: 680;
}

p {
  margin: 4px 0 0;
  color: var(--pms-muted);
}
</style>
