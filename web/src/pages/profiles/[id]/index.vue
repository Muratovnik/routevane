<script setup lang="ts">
import { computed } from 'vue'

import SendConnectionDialog from '@/features/devices/ui/SendConnectionDialog.vue'
import SendPanel from '@/features/send-artifact/ui/SendPanel.vue'
import ProfileView from '@/features/view-profile/ui/ProfileView.vue'
import { useLocale } from '@/shared/i18n/useLocale'
import AppShell from '@/widgets/app-shell/ui/AppShell.vue'

const route = useRoute()
const { t } = useLocale()

const profileId = computed(() => {
  const value = route.params.id
  return typeof value === 'string' ? value : ''
})

useHead({
  title: computed(
    () => `${t('shell.product')} · ${t('shell.nav.profiles').toLowerCase()}`,
  ),
})
</script>

<template>
  <AppShell>
    <!-- The profile is where a format is sent from: the send panel opens over
         it, and a new connection can be bound without leaving it. -->
    <ProfileView :profile-id="profileId">
      <template #send="{ context, applied, busy, deviceBound }">
        <SendPanel
          :key="`${context.outputID}:${context.artifactID}`"
          :artifact-id="context.artifactID"
          :output-id="context.outputID"
          embedded
          :group-prefix="context.groupPrefix"
          :heading="context.heading"
          :preferred-device-id="context.preferredDeviceID"
          :target="context.target"
          :target-id="context.targetID"
          @imported="applied"
          @applied="applied"
          @delivery-failed="applied"
          @busy="busy"
          @bound="deviceBound(context.outputID, $event)"
        >
          <template
            #connection="{ requirements, storeAvailable, closed, bound }"
          >
            <SendConnectionDialog
              :output-id="context.outputID"
              :target-id="context.targetID"
              :requirements="requirements"
              :store-available="storeAvailable"
              @busy="busy"
              @close="closed"
              @bound="bound"
            />
          </template>
        </SendPanel>
      </template>
    </ProfileView>
  </AppShell>
</template>
