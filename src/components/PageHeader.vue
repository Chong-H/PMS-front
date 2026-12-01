<script setup lang="ts">
defineProps<{
  title: string
  description?: string
}>()
</script>

<template>
  <header class="page-heading">
    <div class="heading-copy">
      <h1>{{ title }}</h1>
      <p v-if="description">{{ description }}</p>
    </div>
    <div v-if="$slots.actions" class="page-actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<style scoped>
.page-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 13px 18px;
  min-width: 0;
}

.heading-copy {
  min-width: 0;
}

h1 {
  margin: 0;
  color: var(--pms-text);
  font-size: clamp(32px, 4.7vw, 43px);
  font-weight: 760;
  line-height: 1.13;
  letter-spacing: -0.035em;
  overflow-wrap: anywhere;
}

p {
  margin: 9px 0 0;
  color: var(--pms-muted);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.page-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

@media (max-width: 650px) {
  h1 {
    font-size: clamp(31px, 8.7vw, 38px);
  }
}
</style>
