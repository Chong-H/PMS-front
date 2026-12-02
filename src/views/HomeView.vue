<script setup lang="ts">
import { ArrowRight, FolderOpen, KeyRound, Plus, Search, ShieldAlert } from '@lucide/vue'
import { NButton } from 'naive-ui'
import { RouterLink } from 'vue-router'
import { t } from '@/preferences'

const shortcuts = [
  { to: '/Browse', title: ['浏览账号', 'Browse accounts'], description: ['按分类查看和编辑账号', 'View and edit accounts by category'], icon: FolderOpen },
  { to: '/Queryview', title: ['快速查询', 'Quick search'], description: ['按名称或备注查找账号', 'Find accounts by name or note'], icon: Search },
] as const
</script>

<template>
  <section class="workspace-page" :aria-label="t('首页', 'Home')">
    <section class="workspace-hero" aria-labelledby="workspace-vault-heading">
      <div class="hero-copy">
        <h2 id="workspace-vault-heading">{{ t('你的账号库', 'Your account vault') }}</h2>
        <p>{{ t('保存登录信息、备注和双重验证码密钥。', 'Keep login details, notes and two-factor authentication keys together.') }}</p>

        <RouterLink to="/add-account" custom v-slot="{ href, navigate }">
          <n-button class="hero-action" tag="a" :href="href" type="primary" round @click="navigate">
            <template #icon><Plus :size="18" aria-hidden="true" /></template>
            {{ t('新增账号', 'Add account') }}
          </n-button>
        </RouterLink>
      </div>

      <div class="vault-mark" aria-hidden="true">
        <span class="vault-mark-center">
          <KeyRound class="vault-key" :stroke-width="1.55" />
        </span>
      </div>
    </section>

    <nav class="workspace-shortcuts" :aria-label="t('账号工具', 'Account tools')">
      <RouterLink v-for="item in shortcuts" :key="item.to" :to="item.to" class="shortcut-link">
        <span class="shortcut-icon" aria-hidden="true">
          <component :is="item.icon" :size="22" :stroke-width="1.8" />
        </span>
        <span class="shortcut-copy">
          <strong>{{ t(item.title[0], item.title[1]) }}</strong>
          <span>{{ t(item.description[0], item.description[1]) }}</span>
        </span>
        <ArrowRight class="shortcut-arrow" :size="18" :stroke-width="1.8" aria-hidden="true" />
      </RouterLink>
    </nav>

    <RouterLink to="/notice" class="shortcut-link notice-link">
      <span class="shortcut-icon" aria-hidden="true">
        <ShieldAlert :size="22" :stroke-width="1.8" />
      </span>
      <span class="shortcut-copy">
        <strong>{{ t('安全公告', 'Security notice') }}</strong>
        <span>{{ t('Root 权限或可疑应用可能导致密码和验证码泄露。', 'Root access or suspicious apps can expose passwords and verification codes.') }}</span>
        <span class="notice-link-label">{{ t('查看完整公告', 'Read full notice') }}</span>
      </span>
      <ArrowRight class="shortcut-arrow" :size="18" :stroke-width="1.8" aria-hidden="true" />
    </RouterLink>
  </section>
</template>

<style scoped>
.workspace-hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: clamp(12px, 4vw, 44px);
  padding: clamp(22px, 4.2vw, 42px);
  border: 1px solid var(--pms-line);
  border-radius: 26px;
  background: var(--pms-hero);
  color: var(--pms-hero-ink);
}

.hero-copy {
  min-width: 0;
}

.hero-copy h2 {
  margin: 0;
  font-size: clamp(25px, 4vw, 38px);
  font-weight: 760;
  line-height: 1.14;
  letter-spacing: -0.035em;
}

.hero-copy p {
  max-width: 30ch;
  margin: 9px 0 21px;
  color: var(--pms-hero-muted);
  font-size: 14px;
  line-height: 1.6;
}

.hero-action {
  min-height: 44px;
  font-weight: 680;
}

.vault-mark {
  display: grid;
  place-items: center;
  width: clamp(84px, 22vw, 156px);
  aspect-ratio: 1;
  border: 1px solid color-mix(in srgb, var(--pms-hero-muted) 26%, transparent);
  border-radius: 35%;
  transform: rotate(-9deg);
}

.vault-mark-center {
  display: grid;
  place-items: center;
  width: 74%;
  aspect-ratio: 1;
  border-radius: 35%;
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}

.vault-key {
  width: 50%;
  height: auto;
  transform: rotate(9deg);
}

.workspace-shortcuts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.shortcut-link {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 87px;
  padding: 14px;
  border: 1px solid var(--pms-line);
  border-radius: 18px;
  background: var(--pms-surface);
  color: var(--pms-text);
}

.shortcut-link:hover {
  background: var(--pms-subtle);
}

.shortcut-link:focus-visible {
  outline-offset: -2px;
}

.shortcut-icon {
  display: grid;
  place-items: center;
  width: 43px;
  height: 43px;
  border-radius: 50%;
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}

.shortcut-copy {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}

.shortcut-copy strong {
  font-size: 16px;
  font-weight: 720;
  line-height: 1.3;
}

.shortcut-copy span {
  color: var(--pms-muted);
  font-size: 13px;
  line-height: 1.45;
}

.shortcut-arrow {
  color: var(--pms-muted);
}

.notice-link {
  min-height: 70px;
}

.shortcut-copy > .notice-link-label {
  color: var(--pms-accent);
  font-weight: 650;
}

@media (max-width: 650px) {
  .workspace-shortcuts {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    border: 1px solid var(--pms-line);
    border-radius: 20px;
    background: var(--pms-surface);
  }

  .workspace-shortcuts .shortcut-link {
    min-height: 70px;
    border: 0;
    border-radius: 19px 19px 0 0;
  }

  .workspace-shortcuts .shortcut-link + .shortcut-link {
    border-top: 1px solid var(--pms-line);
    border-radius: 0 0 19px 19px;
  }
}

@media (max-width: 360px) {
  .workspace-hero {
    gap: 10px;
    padding-inline: 17px;
  }

  .vault-mark {
    width: 69px;
  }
}
</style>
