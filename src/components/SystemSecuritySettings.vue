<script setup lang="ts">
import { Fingerprint, Monitor } from '@lucide/vue'
import { NCard } from 'naive-ui'
import { t } from '@/preferences'
</script>

<template>
  <n-card class="content-card system-security">
    <section>
      <h2><Fingerprint :size="21" aria-hidden="true" />{{ t('安卓：指纹验证', 'Android: fingerprint verification') }}</h2>
      <p>{{ t('开屏和切换数据模式时，可使用设备系统中已录入的指纹。请在手机的系统设置中管理指纹。启用手势后，也可在手势窗口选择系统验证。', 'At startup and when changing data mode, you can use fingerprints enrolled in Android settings. When pattern unlock is enabled, system verification remains available in the pattern dialog.') }}</p>
    </section>
    <section>
      <h2><Monitor :size="21" aria-hidden="true" />{{ t('Windows：系统解锁', 'Windows: system verification') }}</h2>
      <p>{{ t('可使用 Windows Hello 系统窗口。PIN、指纹或人脸等可用选项由 Windows 提供；启用手势后，也可在手势窗口选择系统验证。', 'Use the Windows Hello prompt with the PIN, fingerprint or face options provided by Windows. When pattern unlock is enabled, system verification remains available in the pattern dialog.') }}</p>
    </section>
    <p>{{ t('没有设置手势时，系统验证沿用原版规则。启动验证取消或失败时可重试或退出；切换数据模式验证取消或失败时保留原模式。浏览器可设置手势，但不调用安装版的系统验证。', 'Without a saved pattern, the original system verification rules apply. Cancelled or failed startup verification stays locked; cancelled or failed data-mode verification retains the current mode. Browsers support pattern unlock but do not invoke the installed app’s system verification.') }}</p>
    <p>{{ t('本地账号按当前 AES 密钥自动读取，无需另外打开或解锁账号库。密钥不匹配的条目显示无法解密，原密文会保留。账号库备份在“数据模式”中导入合并，旧格式可能需要原密钥或密码。', 'Local accounts are read automatically using the active AES key, with no separate vault unlock step. Records with a different key appear as unreadable and retain their ciphertext. Import and merge vault backups in Data mode settings; older formats may require their original key or password.') }}</p>
  </n-card>
</template>

<style scoped>
.system-security :deep(.n-card__content) { display: grid; gap: 20px; }
.system-security h2 { display: flex; align-items: center; gap: 9px; margin: 0 0 8px; color: var(--pms-text); font-size: 17px; font-weight: 680; }
.system-security h2 svg { flex-shrink: 0; color: var(--pms-accent); }
.system-security p { margin: 0; color: var(--pms-muted); font-size: 14px; line-height: 1.75; }
</style>
