<script setup lang="ts">
import { computed } from 'vue'
import type { NuxtError } from '#app'
import { useLocale } from '@/shared/i18n/useLocale'
import RvPageHeader from '@/shared/ui/RvPageHeader.vue'
import RvButton from '@/shared/ui/RvButton.vue'

const props = defineProps<{ error: NuxtError }>()
const { locale, t } = useLocale()
const heading = computed(() =>
  t(
    props.error.statusCode === 404
      ? 'error.pageNotFound'
      : 'error.pageUnavailable',
  ),
)
useHead({
  title: computed(() => `${t('shell.product')} · ${heading.value}`),
  htmlAttrs: { lang: locale },
})
</script>

<template>
  <main class="route-error">
    <span class="route-error__product">{{ t('shell.product') }}</span>
    <RvPageHeader :title="heading" title-id="error-title" />
    <RvButton href="/" variant="primary">{{ t('error.backHome') }}</RvButton>
  </main>
</template>

<style scoped>
.route-error {
  display: grid;
  gap: var(--rv-space-5);
  justify-items: start;
  align-content: center;
  min-height: 100dvh;
  max-width: var(--rv-measure-prose);
  margin-inline: auto;
  padding: var(--rv-space-6);
  color: var(--rv-color-ink);
}

.route-error__product {
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-meta);
}
</style>
