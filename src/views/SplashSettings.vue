<template>
  <div class="page-shell">
    <n-card class="card-panel" bordered>
      <div class="settings-header">
        <h2 class="page-title">{{ t('开屏背景设置', 'Splash Background') }}</h2>
        <p class="page-subtitle">{{ t('上传图片作为启动画面背景', 'Upload images for the launch screen') }}</p>
      </div>

      <div class="bg-grid">
        <div
          v-for="bg in splashBackgrounds"
          :key="bg.id"
          class="bg-card"
          :class="{ active: bg.id === activeSplashBackgroundId }"
          @click="handleActivate(bg.id)"
        >
          <div class="bg-preview">
            <div v-if="bg.dataUrl" class="bg-image" :style="{ backgroundImage: `url(${bg.dataUrl})` }"></div>
            <div v-else class="bg-gradient"></div>
          </div>
          <div class="bg-info">
            <span class="bg-name">{{ bg.name }}</span>
            <n-button
              v-if="!bg.id.startsWith('builtin-') && bg.id !== 'default'"
              size="tiny"
              text
              type="error"
              @click.stop="handleRemove(bg.id)"
            >
              {{ t('删除', 'Delete') }}
            </n-button>
          </div>
        </div>

        <div class="bg-card add-card" @click="triggerUpload">
          <div class="add-icon">
            <Plus :size="32" />
          </div>
          <span class="add-label">{{ t('上传新图片', 'Upload image') }}</span>
        </div>
      </div>

      <input
        ref="fileInput"
        type="file"
        accept="image/*"
        style="display: none"
        @change="handleFileChange"
      />
    </n-card>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { NButton, NCard, useMessage } from 'naive-ui'
import { Plus } from '@lucide/vue'
import {
  t,
  splashBackgrounds,
  activeSplashBackgroundId,
  addSplashBackground,
  removeSplashBackground,
  setActiveSplashBackground,
} from '@/preferences'

const message = useMessage()
const fileInput = ref<HTMLInputElement>()

function triggerUpload() {
  fileInput.value?.click()
}

function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return

  if (file.size > 5 * 1024 * 1024) {
    message.error(t('图片太大，最大 5MB', 'Image too large, max 5MB'))
    return
  }

  const reader = new FileReader()
  reader.onload = (e) => {
    const dataUrl = e.target?.result as string
    const name = file.name.replace(/\.[^.]+$/, '')
    const id = addSplashBackground(name, dataUrl)
    setActiveSplashBackground(id)
    message.success(t('上传成功', 'Uploaded'))
  }
  reader.onerror = () => {
    message.error(t('读取失败', 'Failed to read'))
  }
  reader.readAsDataURL(file)
  input.value = ''
}

function handleActivate(id: string) {
  setActiveSplashBackground(id)
  message.success(t('已激活', 'Activated'))
}

function handleRemove(id: string) {
  removeSplashBackground(id)
  message.success(t('已删除', 'Deleted'))
}
</script>

<style scoped>
.settings-header {
  margin-bottom: 24px;
}

.bg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 16px;
}

.bg-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border: 2px solid transparent;
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.2s;
}

.bg-card:hover {
  border-color: var(--pms-action-dim);
}

.bg-card.active {
  border-color: var(--pms-action);
  background: var(--pms-action-dim);
}

.bg-preview {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: 6px;
  overflow: hidden;
  background: #1a1a1a;
}

.bg-image {
  width: 100%;
  height: 100%;
  background-size: cover;
  background-position: center;
}

.bg-gradient {
  width: 100%;
  height: 100%;
  background:
    radial-gradient(ellipse at 10% 26%, #ffe2ee 0%, #ffb4dc 10%, transparent 30%),
    radial-gradient(ellipse at 23% 76%, #8ce9ff 0%, #76aff9 17%, transparent 43%),
    radial-gradient(ellipse at 39% 22%, #f28ed0 0%, #eda7e8 14%, transparent 47%),
    radial-gradient(ellipse at 63% 33%, #a6d9ff 0%, #8195f9 17%, transparent 48%),
    radial-gradient(ellipse at 77% 90%, #ff9ccc 0%, transparent 50%),
    linear-gradient(145deg, #84cafe 4%, #e0a7ea 33%, #ac99ee 63%, #f18ac8 100%);
  filter: blur(3px);
}

.bg-info {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.bg-name {
  flex: 1;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.add-card {
  border: 2px dashed var(--pms-dim);
  justify-content: center;
  align-items: center;
  min-height: 140px;
}

.add-card:hover {
  border-color: var(--pms-action);
  background: var(--pms-action-dim);
}

.add-icon {
  color: var(--pms-action);
  opacity: 0.7;
}

.add-label {
  font-size: 13px;
  opacity: 0.75;
}
</style>
