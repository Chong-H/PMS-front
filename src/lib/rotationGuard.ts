import { computed, ref } from 'vue'
import { store } from '@/stores/storeAuth'

/** Set by the remote rotation journal, including while a rotation is paused. */
export const remoteRotationPending = ref(false)
export const remoteRotationScope = ref<string | null>(null)
export const remoteRotationBusy = ref(false)

export const remoteRotationBlocksWrites = computed(() => remoteRotationPending.value
  && remoteRotationScope.value === store.apiBaseUrl.trim().replace(/\/+$/, ''))
