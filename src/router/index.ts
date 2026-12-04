import { createRouter, createWebHashHistory } from 'vue-router'
import { workspaceReady } from '@/startup'

const settings = () => import('../views/SettingsView.vue')
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('../views/HomeView.vue') },
    { path: '/Browse', name: 'Browse', component: () => import('../views/BrowseView.vue') },
    { path: '/Queryview', name: 'Queryview', component: () => import('../views/Query.vue') },
    { path: '/add-account', name: 'AddAccount', component: () => import('../views/AddAccount.vue') },
    { path: '/2fa', name: 'two-factor', component: () => import('../views/TwoFactorView.vue') },
    { path: '/settings', name: 'settings', component: settings },
    { path: '/settings/:section(security|language|theme|data|server|keys)', name: 'settings-section', component: settings },
    { path: '/splash-settings', name: 'splash-settings', component: () => import('../views/SplashSettings.vue') },
    { path: '/notice', name: 'notice', component: () => import('../views/NoticeView.vue') },
    { path: '/about', name: 'about', component: () => import('../views/AboutView.vue') },
  ],
})

// Hold the first navigation, including direct links, before loading its component.
router.beforeEach(() => workspaceReady)

export default router
