<script setup lang="ts">
import { computed } from 'vue'

import CreateProfile from '@/features/create-profile/ui/CreateProfile.vue'
import { useLocale } from '@/shared/i18n/useLocale'
import { parseLibraryPageHash } from '@/shared/lib/listsHash'
import { profilePageHash } from '@/shared/lib/profileHash'
import AppShell from '@/widgets/app-shell/ui/AppShell.vue'

const router = useRouter()
const initialList = parseLibraryPageHash(useRoute().hash).list
const { t } = useLocale()

useHead({
  title: computed(
    () => `${t('shell.product')} · ${t('create.title').toLowerCase()}`,
  ),
})

const onCreated = (profileID: string, targetID: string): void => {
  void router.push(
    `/profiles/${profileID}${profilePageHash({ setup: targetID, tab: 'outputs' })}`,
  )
}
</script>

<template>
  <AppShell>
    <CreateProfile :initial-list="initialList" @created="onCreated" />
  </AppShell>
</template>
