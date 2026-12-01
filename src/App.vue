<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { FolderOpen, House, Info, Moon, Plus, Search, Settings, ShieldCheck, Sun } from '@lucide/vue'
import { darkTheme, NConfigProvider, NDialogProvider, NMessageProvider, zhCN } from 'naive-ui'
import { blackGreenThemeOverrides, lightGreenThemeOverrides } from '@/theme'
import AppSplash from '@/components/AppSplash.vue'
import appConfig from '../src-tauri/tauri.conf.json'

const appName = appConfig.productName

const navItems = [
  { to: '/', label: '首页', shortLabel: '首页', icon: House },
  { to: '/Browse', label: '浏览账号', shortLabel: '浏览', icon: FolderOpen },
  { to: '/Queryview', label: '查询账号', shortLabel: '查询', icon: Search },
  { to: '/add-account', label: '新增账号', shortLabel: '新增', icon: Plus },
  { to: '/settings', label: '设置', shortLabel: '设置', icon: Settings },
]

type Theme = 'dark' | 'light'

const themeStorageKey = 'pms-theme'

function readTheme(): Theme {
  try {
    return localStorage.getItem(themeStorageKey) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

const theme = ref<Theme>(readTheme())
const isDark = computed(() => theme.value === 'dark')
const themeToggleLabel = computed(() => isDark.value ? '切换到白绿配色' : '切换到黑绿配色')
const themeToggleIcon = computed(() => isDark.value ? Sun : Moon)

function toggleTheme() {
  theme.value = isDark.value ? 'light' : 'dark'
}

watch(theme, (value) => {
  document.documentElement.dataset.pmsTheme = value
  try {
    localStorage.setItem(themeStorageKey, value)
  } catch {
    // The selected palette still applies for the current session.
  }
}, { immediate: true })

const route = useRoute()
const content = ref<HTMLElement | null>(null)
const showSplash = ref(true)

watch(() => route.path, () => {
  content.value?.scrollTo({ top: 0 })
  content.value?.focus({ preventScroll: true })
}, { flush: 'post' })
</script>

<template>
  <n-config-provider
    :locale="zhCN"
    :theme="isDark ? darkTheme : null"
    :theme-overrides="isDark ? blackGreenThemeOverrides : lightGreenThemeOverrides"
  >
    <n-message-provider placement="top" :max="3">
      <n-dialog-provider>
        <Transition name="splash">
          <AppSplash v-if="showSplash" @complete="showSplash = false" />
        </Transition>
        <div class="app-shell" :inert="showSplash">
          <aside class="desktop-rail" aria-label="应用导航">
            <RouterLink to="/" class="brand" :aria-label="`${appName} 首页`">
              <span class="brand-icon"><ShieldCheck :size="22" aria-hidden="true" /></span>
              <span class="brand-text"><strong>{{ appName }}</strong><span>账号管理</span></span>
            </RouterLink>

            <nav class="desktop-nav" aria-label="主导航">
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
              <button
                type="button"
                class="rail-link rail-theme-toggle"
                :aria-label="themeToggleLabel"
                :title="themeToggleLabel"
                @click="toggleTheme"
              >
                <component :is="themeToggleIcon" :size="18" :stroke-width="1.8" aria-hidden="true" />
                {{ isDark ? '切换白绿' : '切换黑绿' }}
              </button>
              <RouterLink to="/about" class="rail-link" exact-active-class="is-active">
                <Info :size="18" :stroke-width="1.8" aria-hidden="true" />
                关于 {{ appName }}
              </RouterLink>
            </div>
          </aside>

          <header class="mobile-brand">
            <RouterLink to="/" class="brand" :aria-label="`${appName} 首页`">
              <span class="brand-icon"><ShieldCheck :size="20" aria-hidden="true" /></span>
              <span class="brand-text"><strong>{{ appName }}</strong></span>
            </RouterLink>
            <div class="mobile-header-actions">
              <button
                type="button"
                class="mobile-header-action"
                :aria-label="themeToggleLabel"
                :title="themeToggleLabel"
                @click="toggleTheme"
              >
                <component :is="themeToggleIcon" :size="21" :stroke-width="1.8" aria-hidden="true" />
              </button>
              <RouterLink to="/about" class="mobile-header-action mobile-about" :aria-label="`关于 ${appName}`">
                <Info :size="21" aria-hidden="true" />
              </RouterLink>
            </div>
          </header>

          <main ref="content" id="app-content" class="app-content" tabindex="-1">
            <div class="content-frame">
              <RouterView />
            </div>
          </main>

          <nav class="mobile-nav" aria-label="主导航">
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

.desktop-rail .brand {
  padding-inline: 8px;
}

.brand-icon {
  display: grid;
  flex: 0 0 auto;
  width: 37px;
  height: 37px;
  place-items: center;
  border-radius: 50%;
  background: var(--pms-subtle);
  color: var(--pms-accent);
}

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

.rail-theme-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  text-align: start;
  cursor: pointer;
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

  .mobile-brand .brand-icon {
    width: 35px;
    height: 35px;
  }

  .mobile-header-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .mobile-header-action {
    display: grid;
    width: 44px;
    height: 44px;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--pms-muted);
    cursor: pointer;
  }

  .mobile-header-action:hover {
    color: var(--pms-text);
    background: var(--pms-subtle);
  }

  .mobile-about[aria-current="page"] {
    color: var(--pms-accent);
    background: var(--pms-accent-soft);
  }

  .app-content {
    padding: 24px max(17px, env(safe-area-inset-right)) 26px max(17px, env(safe-area-inset-left));
  }

  .mobile-nav {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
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
