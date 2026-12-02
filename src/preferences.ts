import { ref } from 'vue'

type Language = 'zh-CN' | 'en'
type Theme = 'dark' | 'light'

export interface SplashBackground {
  id: string
  name: string
  dataUrl: string
}

const DEFAULT_BACKGROUNDS: SplashBackground[] = [
  {
    id: 'default',
    name: '默认渐变',
    dataUrl: '', // 空表示用原来的CSS渐变
  },
  {
    id: 'builtin-1',
    name: '梦幻虹彩',
    dataUrl: '/backgrounds/wise-梦幻虹彩水晶渐变背景.png',
  },
  {
    id: 'builtin-2',
    name: '绿色青黛',
    dataUrl: '/backgrounds/wise-绿色青黛流彩纹理背景.png',
  },
  {
    id: 'builtin-3',
    name: '青碧流彩',
    dataUrl: '/backgrounds/wise-青碧流彩水彩纹理背景.png',
  },
]

function readPreference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Preferences still apply to this session if browser storage is unavailable.
  }
}

const savedLanguage = readPreference('pms-language')
const systemLanguage = navigator.language.toLowerCase().split('-')[0]
export const language = ref<Language>(
  savedLanguage === 'en' || savedLanguage === 'zh-CN'
    ? savedLanguage
    : systemLanguage === 'en' ? 'en' : 'zh-CN',
)
export const theme = ref<Theme>(readPreference('pms-theme') === 'light' ? 'light' : 'dark')

function readBackgrounds(): SplashBackground[] {
  try {
    const saved = localStorage.getItem('pms-splash-backgrounds')
    if (!saved) return DEFAULT_BACKGROUNDS
    const parsed = JSON.parse(saved)
    return Array.isArray(parsed) ? parsed : DEFAULT_BACKGROUNDS
  } catch {
    return DEFAULT_BACKGROUNDS
  }
}

function readActiveBackgroundId(): string {
  return readPreference('pms-splash-active-bg') || 'default'
}

export const splashBackgrounds = ref<SplashBackground[]>(readBackgrounds())
export const activeSplashBackgroundId = ref<string>(readActiveBackgroundId())
document.documentElement.lang = language.value
document.documentElement.dataset.pmsTheme = theme.value

export function t(chinese: string, english: string) {
  return language.value === 'en' ? english : chinese
}

export function setLanguage(value: Language) {
  language.value = value
  document.documentElement.lang = value
  savePreference('pms-language', value)
}

export function setTheme(value: Theme) {
  theme.value = value
  document.documentElement.dataset.pmsTheme = value
  savePreference('pms-theme', value)
}

export function addSplashBackground(name: string, dataUrl: string) {
  const id = `custom-${Date.now()}`
  const newBg: SplashBackground = { id, name, dataUrl }
  splashBackgrounds.value.push(newBg)
  savePreference('pms-splash-backgrounds', JSON.stringify(splashBackgrounds.value))
  return id
}

export function removeSplashBackground(id: string) {
  if (id.startsWith('builtin-') || id === 'default') {
    return // 内置背景不能删除
  }
  splashBackgrounds.value = splashBackgrounds.value.filter((bg) => bg.id !== id)
  savePreference('pms-splash-backgrounds', JSON.stringify(splashBackgrounds.value))
  if (activeSplashBackgroundId.value === id) {
    setActiveSplashBackground('default')
  }
}

export function setActiveSplashBackground(id: string) {
  activeSplashBackgroundId.value = id
  savePreference('pms-splash-active-bg', id)
}

export function getActiveSplashBackground(): SplashBackground | undefined {
  return splashBackgrounds.value.find((bg) => bg.id === activeSplashBackgroundId.value)
}
