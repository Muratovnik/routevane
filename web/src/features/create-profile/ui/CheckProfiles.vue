<script setup lang="ts">
import { ref, watch } from 'vue'

import { failureKind, type FailureKind } from '@/shared/api/http'
import { loadProfilePage, type ProfileCardPage } from '@/shared/api/profiles'
import { useLocale } from '@/shared/i18n/useLocale'
import RvButton from '@/shared/ui/RvButton.vue'
import RvDialog from '@/shared/ui/RvDialog.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ missing: [] }>()
const { formatMoment, t, tc } = useLocale()
const page = ref<ProfileCardPage | null>(null)
const failure = ref<FailureKind | null>(null)
let generation = 0

// Inspect the newest active profiles without navigating away from the draft.
// Similar names and lists are legitimate and never identify a lost response.
const read = async (): Promise<void> => {
  const request = ++generation
  page.value = null
  failure.value = null
  try {
    const fresh = await loadProfilePage('active')
    if (request === generation) page.value = fresh
  } catch (reason) {
    if (request === generation) failure.value = failureKind(reason)
  }
}

watch(open, (shown) => {
  if (shown) void read()
  else generation++
})
</script>

<template>
  <RvDialog
    v-model:open="open"
    :close-label="t('action.close')"
    :title="t('create.check')"
    :description="t('create.check.body')"
    variant="panel"
  >
    <RvStateNotice
      v-if="failure"
      live
      :title="t('profiles.failed')"
      :body="t(`failure.${failure}.body`)"
      tone="failed"
    >
      <template #action>
        <RvButton @click="read">{{ t('action.retry') }}</RvButton>
      </template>
    </RvStateNotice>
    <RvStateNotice
      v-else-if="!page"
      live
      :title="t('profiles.loading')"
      tone="busy"
    />
    <div v-else class="check">
      <p v-if="!page.profiles.length" role="status">
        {{ t('create.check.empty') }}
      </p>
      <ul v-else class="check__rows">
        <li
          v-for="profile in page.profiles"
          :key="profile.id"
          class="check__row"
        >
          <NuxtLink :to="`/profiles/${profile.id}`">{{
            profile.name
          }}</NuxtLink>
          <span class="check__details"
            >{{ formatMoment(profile.createdAt) }} ·
            {{ tc('create.category.size', profile.resolved.length) }}</span
          >
        </li>
      </ul>
      <NuxtLink v-if="page.nextCursor" to="/">{{
        t('create.check.all')
      }}</NuxtLink>
    </div>
    <template v-if="page" #footer>
      <RvButton @click="emit('missing')">{{
        t('create.check.absent')
      }}</RvButton>
    </template>
  </RvDialog>
</template>

<style scoped>
.check,
.check__rows,
.check__row {
  display: grid;
  min-width: 0;
  gap: var(--rv-space-3);
}

.check__row {
  gap: var(--rv-space-1);
}

.check a {
  color: var(--rv-color-accent-ink);
  overflow-wrap: anywhere;
}

.check__details {
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
}
</style>
