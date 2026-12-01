<script setup lang="ts">
import { ArrowRight, FolderOpen, KeyRound, Plus, Search } from '@lucide/vue'
import { NAlert, NButton } from 'naive-ui'
import { RouterLink } from 'vue-router'
import PageHeader from '@/components/PageHeader.vue'

const shortcuts = [
  { to: '/Browse', title: '浏览账号', description: '按分类查看和编辑账号', icon: FolderOpen },
  { to: '/Queryview', title: '快速查询', description: '按名称或备注查找账号', icon: Search },
]
</script>

<template>
  <section class="workspace-page">
    <PageHeader title="账号工作台" />

    <section class="workspace-hero" aria-labelledby="workspace-vault-heading">
      <div class="hero-copy">
        <h2 id="workspace-vault-heading">你的账号库</h2>
        <p>保存登录信息、备注和双重验证码密钥。</p>

        <RouterLink to="/add-account" custom v-slot="{ href, navigate }">
          <n-button class="hero-action" tag="a" :href="href" type="primary" round @click="navigate">
            <template #icon><Plus :size="18" aria-hidden="true" /></template>
            新增账号
          </n-button>
        </RouterLink>
      </div>

      <div class="vault-mark" aria-hidden="true">
        <span class="vault-mark-center">
          <KeyRound class="vault-key" :stroke-width="1.55" />
        </span>
      </div>
    </section>

    <nav class="workspace-shortcuts" aria-label="账号工具">
      <RouterLink v-for="item in shortcuts" :key="item.to" :to="item.to" class="shortcut-link">
        <span class="shortcut-icon" aria-hidden="true">
          <component :is="item.icon" :size="22" :stroke-width="1.8" />
        </span>
        <span class="shortcut-copy">
          <strong>{{ item.title }}</strong>
          <span>{{ item.description }}</span>
        </span>
        <ArrowRight class="shortcut-arrow" :size="18" :stroke-width="1.8" aria-hidden="true" />
      </RouterLink>
    </nav>

    <n-alert class="home-notice" type="warning" title="使用说明" :bordered="false">
      本应用仅供个人使用。请勿用于正式或涉及资金的场景，使用风险由使用者承担。
    </n-alert>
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

.home-notice {
  max-width: 780px;
}

@media (max-width: 650px) {
  .workspace-shortcuts {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    border: 1px solid var(--pms-line);
    border-radius: 20px;
    background: var(--pms-surface);
  }

  .shortcut-link {
    min-height: 70px;
    border: 0;
    border-radius: 19px 19px 0 0;
  }

  .shortcut-link + .shortcut-link {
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
