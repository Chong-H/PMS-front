<script setup lang="ts">
import { ArrowLeft, ChevronRight, HardDrive, Image, KeyRound, Languages, Palette, Server, ShieldCheck } from '@lucide/vue'
import { NButton, NCard, NRadio, NRadioGroup } from 'naive-ui'
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import KeySettings from '@/components/KeySettings.vue'
import PageHeader from '@/components/PageHeader.vue'
import ServerSettings from '@/components/ServerSettings.vue'
import DataSettings from '@/components/DataSettings.vue'
import SystemSecuritySettings from '@/components/SystemSecuritySettings.vue'
import GestureUnlockSettings from '@/components/GestureUnlockSettings.vue'
import { language, setLanguage, setTheme, t, theme } from '@/preferences'

const route = useRoute()
const sections = [
  { id: 'security', title: ['安全验证', 'Security verification'], description: ['添加手机和电脑通用的手势解锁，或使用设备系统验证。', 'Add pattern unlock for phone and computer, or use system verification.'], icon: ShieldCheck },
  { id: 'language', title: ['语言', 'Language'], description: ['选择界面显示语言。', 'Choose your display language.'], icon: Languages },
  { id: 'theme', title: ['主题', 'Theme'], description: ['选择黑绿或白绿配色。', 'Choose the dark or light green theme.'], icon: Palette },
  { id: 'data', title: ['数据模式', 'Data mode'], description: ['切换本地与远端账号库，管理本地加密备份。', 'Switch between local and remote vaults and manage encrypted local backups.'], icon: HardDrive },
  { id: 'server', title: ['服务器连接', 'Server connection'], description: ['配置后端 API 地址和鉴权密钥。', 'Set the backend API address and authentication key.'], icon: Server },
  { id: 'keys', title: ['AES 密钥', 'AES keys'], description: ['管理用于解密账号的密钥。', 'Manage the keys used to decrypt accounts.'], icon: KeyRound },
] as const
const otherLinks = [
  { id: 'splash-settings', path: '/splash-settings', title: ['开屏背景', 'Splash background'], description: ['自定义启动画面背景图片。', 'Customize the launch screen background.'], icon: Image },
] as const
const section = computed(() => sections.find((item) => item.id === route.params.section))
const themeChoices = [
  { value: 'dark', label: ['黑绿配色', 'Dark green'] },
  { value: 'light', label: ['白绿配色', 'Light green'] },
] as const

function changeLanguage(value: string | number | boolean) {
  if (value === 'zh-CN' || value === 'en') setLanguage(value)
}

function changeTheme(value: string | number | boolean) {
  if (value === 'dark' || value === 'light') setTheme(value)
}
</script>

<template>
  <section class="workspace-page settings-page">
    <PageHeader
      :title="section ? t(section.title[0], section.title[1]) : t('设置', 'Settings')"
      :description="section ? t(section.description[0], section.description[1]) : undefined"
    >
      <template v-if="section" #actions>
        <RouterLink to="/settings" custom v-slot="{ href, navigate }">
          <n-button tag="a" :href="href" secondary @click="navigate">
            <template #icon><ArrowLeft :size="17" aria-hidden="true" /></template>
            {{ t('返回设置', 'Back to settings') }}
          </n-button>
        </RouterLink>
      </template>
    </PageHeader>

    <nav v-if="!section" class="settings-links" :aria-label="t('设置分类', 'Settings sections')">
      <RouterLink v-for="item in sections" :key="item.id" :to="'/settings/' + item.id" class="settings-link">
        <span class="settings-link-icon" aria-hidden="true">
          <component :is="item.icon" :size="21" :stroke-width="1.8" />
        </span>
        <span class="settings-link-copy">
          <strong>{{ t(item.title[0], item.title[1]) }}</strong>
          <span>{{ t(item.description[0], item.description[1]) }}</span>
        </span>
        <ChevronRight class="settings-link-arrow" :size="19" aria-hidden="true" />
      </RouterLink>
    </nav>

    <nav v-if="!section" class="settings-links other-links" :aria-label="t('其他设置', 'More settings')">
      <RouterLink v-for="item in otherLinks" :key="item.id" :to="item.path" class="settings-link">
        <span class="settings-link-icon" aria-hidden="true">
          <component :is="item.icon" :size="21" :stroke-width="1.8" />
        </span>
        <span class="settings-link-copy">
          <strong>{{ t(item.title[0], item.title[1]) }}</strong>
          <span>{{ t(item.description[0], item.description[1]) }}</span>
        </span>
        <ChevronRight class="settings-link-arrow" :size="19" aria-hidden="true" />
      </RouterLink>
    </nav>

    <n-card v-else-if="section.id === 'language'" class="content-card">
      <n-radio-group
        :value="language"
        name="app-language"
        :aria-label="t('界面语言', 'Display language')"
        class="preference-options"
        @update:value="changeLanguage"
      >
        <n-radio value="zh-CN" class="preference-option" :class="{ selected: language === 'zh-CN' }">
          <span lang="zh-CN">简体中文</span>
        </n-radio>
        <n-radio value="en" class="preference-option" :class="{ selected: language === 'en' }">
          <span lang="en">English</span>
        </n-radio>
      </n-radio-group>
    </n-card>

    <n-card v-else-if="section.id === 'theme'" class="content-card">
      <n-radio-group
        :value="theme"
        name="app-theme"
        :aria-label="t('界面配色', 'Color theme')"
        class="preference-options"
        @update:value="changeTheme"
      >
        <n-radio
          v-for="choice in themeChoices"
          :key="choice.value"
          :value="choice.value"
          class="preference-option"
          :class="{ selected: theme === choice.value }"
        >
          <span class="theme-option">
            <span>{{ t(choice.label[0], choice.label[1]) }}</span>
            <span class="theme-preview" :class="'theme-preview--' + choice.value" aria-hidden="true">
              <span></span><span></span><span></span>
            </span>
          </span>
        </n-radio>
      </n-radio-group>
    </n-card>

    <div v-else-if="section.id === 'security'" class="security-sections">
      <GestureUnlockSettings />
      <SystemSecuritySettings />
    </div>
    <DataSettings v-else-if="section.id === 'data'" />
    <ServerSettings v-else-if="section.id === 'server'" />
    <KeySettings v-else-if="section.id === 'keys'" />
  </section>
</template>

<style scoped>
.settings-page {
  max-width: 790px;
}
.security-sections { display: grid; gap: 20px; }

.settings-links {
  display: grid;
  border: 1px solid var(--pms-line);
  border-radius: 24px;
  background: var(--pms-surface);
}

.other-links {
  margin-top: 20px;
}

.settings-link {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 75px;
  padding: 11px 15px;
  border-radius: 0;
}

.settings-link:first-child {
  border-radius: 23px 23px 0 0;
}

.settings-link:last-child {
  border-radius: 0 0 23px 23px;
}

.settings-link + .settings-link {
  border-top: 1px solid var(--pms-line);
}

.settings-link:hover {
  background: var(--pms-subtle);
}

.settings-link:focus-visible {
  outline-offset: -2px;
}

.settings-link-icon {
  display: grid;
  width: 43px;
  height: 43px;
  place-items: center;
  border-radius: 50%;
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}

.settings-link-copy {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}

.settings-link-copy strong {
  color: var(--pms-text);
  font-size: 16px;
  font-weight: 680;
}

.settings-link-copy > span,
.settings-link-arrow {
  color: var(--pms-muted);
}

.settings-link-copy > span {
  font-size: 13px;
}

.preference-options {
  display: grid;
  gap: 8px;
}

.preference-option {
  align-items: center;
  min-height: 57px;
  padding: 10px 13px;
  border: 1px solid var(--pms-line);
  border-radius: 14px;
  background: var(--pms-subtle);
  font-weight: 600;
}

.preference-option.selected {
  border-color: var(--pms-focus);
  background: var(--pms-accent-soft);
}

.preference-option :deep(.n-radio__label) {
  flex: 1;
  min-width: 0;
}

.theme-option {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.theme-preview {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--pms-line);
  border-radius: 999px;
}

.theme-preview span {
  width: 19px;
  height: 19px;
  border-radius: 50%;
}

.theme-preview span:nth-child(1) {
  background: var(--preview-background);
}

.theme-preview span:nth-child(2) {
  background: var(--preview-surface);
}

.theme-preview span:nth-child(3) {
  background: #9ee86f;
}

.theme-preview--dark {
  --preview-background: #131512;
  --preview-surface: #2a2c29;
}

.theme-preview--light {
  --preview-background: #fbfbf9;
  --preview-surface: #e3e3e1;
}
</style>
