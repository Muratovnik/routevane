<script setup lang="ts">
import type { NuxtError } from '#app'
import { useLocale } from '@/shared/i18n/useLocale'
import RvButton from '@/shared/ui/RvButton.vue'

defineProps<{ error: NuxtError }>()
const { t } = useLocale()
</script>

<template>
  <main class="route-error">
    <h1>
      {{
        t(
          error.statusCode === 404
            ? 'error.pageNotFound'
            : 'error.pageUnavailable',
        )
      }}
    </h1>
    <RvButton href="/" variant="primary">{{ t('error.backHome') }}</RvButton>
  </main>
</template>

<style scoped>
.route-error {
  display: grid;
  gap: var(--rv-space-5);
  justify-items: start;
  padding: var(--rv-space-6);
  color: var(--rv-color-ink);
}
</style>
