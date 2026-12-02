<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { Fingerprint, FolderOpen, House, Info, Search, Settings, Timer } from '@lucide/vue'
import { darkTheme, dateEnUS, dateZhCN, enUS, NButton, NConfigProvider, NDialogProvider, NMessageProvider, zhCN } from 'naive-ui'
import { blackGreenThemeOverrides, lightGreenThemeOverrides } from '@/theme'
import { language, t, theme } from '@/preferences'
import { exitLockedApp, launchState, verifyStartup } from '@/startup'
import AppSplash from '@/components/AppSplash.vue'
import appConfig from '../src-tauri/tauri.conf.json'

const appName = appConfig.productName

const navItems = computed(() => [
  { to: '/', label: t('首页', 'Home'), shortLabel: t('首页', 'Home'), icon: House },
  { to: '/Browse', label: t('浏览账号', 'Browse accounts'), shortLabel: t('浏览', 'Browse'), icon: FolderOpen },
  { to: '/Queryview', label: t('查询账号', 'Search accounts'), shortLabel: t('查询', 'Search'), icon: Search },
  { to: '/2fa', label: t('2FA 验证码', '2FA codes'), shortLabel: '2FA', icon: Timer },
])
const isDark = computed(() => theme.value === 'dark')

const route = useRoute()
const content = ref<HTMLElement | null>(null)
const inSettings = computed(() => route.path === '/settings' || route.path.startsWith('/settings/'))

watch(() => route.path, () => {
  content.value?.scrollTo({ top: 0 })
  content.value?.focus({ preventScroll: true })
}, { flush: 'post' })
</script>

<template>
  <n-config-provider
    :locale="language === 'en' ? enUS : zhCN"
    :date-locale="language === 'en' ? dateEnUS : dateZhCN"
    :theme="isDark ? darkTheme : null"
    :theme-overrides="isDark ? blackGreenThemeOverrides : lightGreenThemeOverrides"
  >
    <n-message-provider placement="top" :max="3">
      <n-dialog-provider>
        <Transition name="splash">
          <AppSplash v-if="launchState === 'splash'" @complete="verifyStartup" />
        </Transition>
        <main v-if="launchState !== 'splash' && launchState !== 'ready'" class="launch-lock">
          <div class="lock-panel">
            <span class="lock-icon"><Fingerprint :size="36" aria-hidden="true" /></span>
            <h1>{{ t('解锁', 'Unlock') }} {{ appName }}</h1>
            <p role="status" aria-live="polite">
              <template v-if="launchState === 'verifying'">{{ t('请完成系统身份验证。', 'Verify your identity in the system prompt.') }}</template>
              <template v-else-if="launchState === 'cancelled'">{{ t('验证已取消，账号库仍处于锁定状态。', 'Verification was cancelled. Your vault is locked.') }}</template>
              <template v-else>{{ t('暂时无法完成验证。请检查设备的解锁设置后重试。', 'Verification is unavailable. Check your device unlock settings and try again.') }}</template>
            </p>
            <div v-if="launchState !== 'verifying'" class="lock-actions">
              <n-button round type="primary" @click="verifyStartup">{{ t('重新验证', 'Try again') }}</n-button>
              <n-button round secondary @click="exitLockedApp">{{ t('退出', 'Exit') }}</n-button>
            </div>
          </div>
        </main>
        <div v-if="launchState === 'ready'" class="app-shell">
          <aside class="desktop-rail" :aria-label="t('应用导航', 'App navigation')">
            <div class="rail-brand">
              <RouterLink to="/settings" class="header-action" :class="{ selected: inSettings }" :title="t('设置', 'Settings')" :aria-label="t('设置', 'Settings')">
                <Settings :size="22" aria-hidden="true" />
              </RouterLink>
              <RouterLink to="/" class="brand" :aria-label="`${appName} ${t('首页', 'home')}`">
                <span class="brand-text"><strong>{{ appName }}</strong><span>{{ t('账号管理', 'Password manager') }}</span></span>
              </RouterLink>
            </div>

            <nav class="desktop-nav" :aria-label="t('主导航', 'Main navigation')">
              <RouterLink
                v-for="item in navItems"
                :key="item.to"
                :to="item.to"
                class="rail-link"
                exact-active-class="is-active"
              >
                <component :is="item.icon" :size="19" :stroke-width="1.8" aria-hidden="true" />
                {{ item.label }}
              </RouterLink>
            </nav>

            <div class="rail-footer">
              <RouterLink to="/about" class="rail-link" exact-active-class="is-active">
                <Info :size="18" :stroke-width="1.8" aria-hidden="true" />
                {{ t('关于', 'About') }} {{ appName }}
              </RouterLink>
            </div>
          </aside>

          <header class="mobile-brand">
            <RouterLink to="/settings" class="header-action" :class="{ selected: inSettings }" :title="t('设置', 'Settings')" :aria-label="t('设置', 'Settings')">
              <Settings :size="22" aria-hidden="true" />
            </RouterLink>
            <RouterLink to="/" class="brand" :aria-label="`${appName} ${t('首页', 'home')}`">
              <span class="brand-text"><strong>{{ appName }}</strong></span>
            </RouterLink>
            <RouterLink to="/about" class="header-action" :aria-label="`${t('关于', 'About')} ${appName}`">
              <Info :size="21" aria-hidden="true" />
            </RouterLink>
          </header>

          <main ref="content" id="app-content" class="app-content" tabindex="-1">
            <div class="content-frame">
              <RouterView />
            </div>
          </main>

          <nav class="mobile-nav" :aria-label="t('主导航', 'Main navigation')">
            <RouterLink
              v-for="item in navItems"
              :key="item.to"
              :to="item.to"
              :aria-label="item.label"
              class="tab-link"
              exact-active-class="is-active"
            >
              <span class="tab-icon">
                <component :is="item.icon" :size="20" :stroke-width="1.85" aria-hidden="true" />
              </span>
              <span>{{ item.shortLabel }}</span>
            </RouterLink>
          </nav>
        </div>
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
.splash-leave-active {
  pointer-events: none;
  transition: opacity 230ms ease-out;
}

.splash-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .splash-leave-active {
    transition: none;
  }
}

.app-shell {
  display: grid;
  grid-template-columns: 178px minmax(0, 1fr);
  height: 100vh;
  height: 100dvh;
  background: var(--pms-bg);
}

.desktop-rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 28px;
  padding: 25px 12px 12px;
  color: var(--pms-text);
  background: var(--pms-surface);
  border-right: 1px solid var(--pms-line);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 11px;
  text-decoration: none;
  color: inherit;
}

.rail-brand { display: flex; align-items: center; gap: 8px; }
.header-action, .lock-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  color: var(--pms-muted);
}
.header-action:hover, .header-action.selected, .header-action[aria-current="page"], .lock-icon {
  background: var(--pms-accent-soft);
  color: var(--pms-accent);
}
.launch-lock { display: grid; min-height: 100vh; min-height: 100dvh; place-items: center; padding: 24px; }
.lock-panel { display: grid; justify-items: center; gap: 12px; max-width: 360px; text-align: center; }
.lock-icon { width: 76px; height: 76px; margin-bottom: 6px; }
.lock-panel h1 { font-size: 26px; font-weight: 700; line-height: 1.2; }
.lock-panel p { color: var(--pms-muted); }
.lock-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 6px; }

.brand-text {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.brand-text strong {
  font-size: 19px;
  line-height: 1.15;
  letter-spacing: 0.01em;
}

.brand-text > span {
  color: var(--pms-muted);
  font-size: 12px;
}

.desktop-nav {
  display: grid;
  align-content: start;
  gap: 5px;
  min-height: 0;
  overflow-y: auto;
  padding: 3px;
}

.rail-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 8px 11px;
  border-radius: 999px;
  color: var(--pms-muted);
  font-weight: 550;
  text-decoration: none;
}

.rail-link:hover {
  color: var(--pms-text);
  background: var(--pms-subtle);
}

.rail-link.is-active {
  color: var(--pms-accent);
  background: var(--pms-accent-soft);
  font-weight: 700;
}

.rail-footer {
  margin-top: auto;
  padding: 11px 3px 3px;
  border-top: 1px solid var(--pms-line);
}

.app-content {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior-y: contain;
  padding: 30px clamp(20px, 3vw, 46px) 36px;
}

.app-content:focus {
  outline: none;
}

.content-frame {
  max-width: 1120px;
  margin-inline: auto;
}

.mobile-brand,
.mobile-nav {
  display: none;
}

@media (min-width: 1050px) {
  .app-shell {
    grid-template-columns: 214px minmax(0, 1fr);
  }

  .desktop-rail {
    padding-inline: 16px;
  }

  .app-content {
    padding-top: 36px;
  }
}

@media (max-width: 650px) {
  .app-shell {
    grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
  }

  .desktop-rail {
    display: none;
  }

  .mobile-brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    min-height: 60px;
    padding: max(7px, env(safe-area-inset-top)) max(17px, env(safe-area-inset-right))
      7px max(17px, env(safe-area-inset-left));
    border-bottom: 1px solid var(--pms-line);
    background: var(--pms-bg);
  }

  .mobile-brand .brand {
    color: var(--pms-text);
  }

  .app-content {
    padding: 24px max(17px, env(safe-area-inset-right)) 26px max(17px, env(safe-area-inset-left));
  }

  .mobile-nav {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    padding: 5px max(3px, env(safe-area-inset-right))
      max(5px, env(safe-area-inset-bottom)) max(3px, env(safe-area-inset-left));
    border-top: 1px solid var(--pms-line);
    background: var(--pms-surface);
  }

  .tab-link {
    display: grid;
    justify-items: center;
    align-content: center;
    gap: 2px;
    min-height: 53px;
    border-radius: 14px;
    color: var(--pms-muted);
    font-size: 12px;
    font-weight: 550;
    text-decoration: none;
  }

  .tab-link.is-active {
    color: var(--pms-accent);
    font-weight: 700;
  }

  .tab-icon {
    display: grid;
    width: 46px;
    height: 29px;
    place-items: center;
    border-radius: 999px;
  }

  .tab-link.is-active .tab-icon svg {
    stroke-width: 2.2;
  }
}
</style>
