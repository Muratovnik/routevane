<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import {
  addressRefused,
  failureBodyKey,
} from '@/features/devices/lib/deviceFailure'
import { keepFocus } from '@/features/devices/lib/keepFocus'
import { useConnectionFields } from '@/features/devices/model/useConnectionFields'
import type { DevicesModel } from '@/features/devices/model/useDevices'
import ConnectionCredential from '@/features/devices/ui/ConnectionCredential.vue'
import ConnectionDelivery from '@/features/devices/ui/ConnectionDelivery.vue'
import ConnectionFields from '@/features/devices/ui/ConnectionFields.vue'
import type { DeviceCard } from '@/shared/api/devices'
import { useNotify } from '@/shared/model/useNotify'
import { useLocale } from '@/shared/i18n/useLocale'
import { targetIcon } from '@/shared/lib/targetIcon'
import RvButton from '@/shared/ui/RvButton.vue'
import RvConfirmDialog from '@/shared/ui/RvConfirmDialog.vue'
import RvFacts from '@/shared/ui/RvFacts.vue'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvMenu from '@/shared/ui/RvMenu.vue'
import RvSection from '@/shared/ui/RvSection.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import type { Fact, MenuItem } from '@/shared/ui/types'

/**
 * One registered connection: what it is, what it is made of, the password it
 * may hold, and whether Routevane may deliver to it without being asked each
 * time.
 *
 * Its target is not among the editable parts. A device that became a different
 * kind of device is a different device, and a stored credential would then
 * point somewhere the operator never approved.
 */
const props = defineProps<{
  connection: DeviceCard
  devices: DevicesModel
  /** The target's name in the reader's language, which the catalog owns. */
  targetTitle: string
}>()

const { notify } = useNotify()
const { t } = useLocale()
const section = useTemplateRef<InstanceType<typeof RvSection>>('section')
const fields = useTemplateRef<InstanceType<typeof ConnectionFields>>('fields')
defineExpose({ focusHeading: (): void => section.value?.focusHeading() })

const requirements = computed(
  () =>
    props.devices.deployableTargets.value.find(
      (target) => target.targetID === props.connection.targetID,
    )?.requirements ?? null,
)
// `ready` means this tab holds a current authoritative answer about what the
// target's deployer needs. Without one the parameters are stated rather than
// edited: the fields to offer are exactly what is unknown.
const requirementsReady = computed(
  () => props.devices.requirementsState.value === 'ready',
)
const deployerKnown = computed(
  () => requirementsReady.value && requirements.value !== null,
)
const disabled = computed(
  () => props.devices.busy.value || props.devices.state.value === 'stale',
)
const isRouter = computed(
  () =>
    props.devices.targets.value.find(
      (target) => target.id === props.connection.targetID,
    )?.kind === 'router',
)

const {
  needsAccount,
  passwordLabel,
  problems: problemsOf,
} = useConnectionFields(
  requirements,
  computed(() => props.connection.targetID),
)

const draft = ref({ account: '', address: '', interfaceName: '', name: '' })
const reveal = ref(false)
const refusedAddress = ref(false)
const forgetting = ref(false)
const saving = ref(false)
// The words under the failure notice, or null when the refusal is stated at its
// own field instead.
const workBodyKey = computed(() => failureBodyKey(props.devices.failure.value))

const restore = (): void => {
  draft.value = {
    account: props.connection.account,
    address: props.connection.address,
    interfaceName: props.connection.interfaceName,
    name: props.connection.name,
  }
  reveal.value = false
  refusedAddress.value = false
}

watch(() => props.connection.id, restore, { immediate: true })
// A refusal was about the address as it was typed; a new address is a new
// question.
watch(
  () => draft.value.address,
  () => {
    refusedAddress.value = false
  },
)

const trimmed = computed(() => ({
  account: draft.value.account.trim(),
  address: draft.value.address.trim(),
  interfaceName: draft.value.interfaceName.trim(),
  name: draft.value.name.trim(),
}))
const problems = computed(() => problemsOf(trimmed.value))

// The destination and account consent was given for. Changing any of them is
// what the server answers by revoking that consent.
const connectionChanged = computed(
  () =>
    trimmed.value.address !== props.connection.address ||
    trimmed.value.account !== props.connection.account ||
    trimmed.value.interfaceName !== props.connection.interfaceName,
)
const dirty = computed(
  () => connectionChanged.value || trimmed.value.name !== props.connection.name,
)

// What a changed destination ends, from what this connection actually holds.
// The password and the delivery are the same facts the confirmation of
// forgetting states, so they share its words. What happens to the groups on
// the router differs: forgetting only stops managing them, while a changed
// destination also means the next send creates them again, so the old ones are
// the operator's to remove (ADR 0040).
const heldConsequences = computed(() => [
  ...(props.connection.credentialStored
    ? [
        props.connection.credentialKind === 'token'
          ? 'auth.token.willRemove'
          : 'devices.consequence.credential',
      ]
    : []),
  ...(props.connection.autoDeliver ? ['devices.consequence.autoDelivery'] : []),
])
const warning = computed(() =>
  connectionChanged.value &&
  (heldConsequences.value.length > 0 || isRouter.value)
    ? [
        ...heldConsequences.value,
        ...(isRouter.value ? ['devices.consequence.routes.edit'] : []),
      ].map((key) => t(key))
    : [],
)
const forgetConsequences = computed(() => [
  ...heldConsequences.value,
  ...(isRouter.value ? ['devices.consequence.routes'] : []),
  'devices.consequence.files',
])

const facts = computed<Fact[]>(() => [
  {
    key: 'address',
    label: t('devices.field.address'),
    mono: true,
    value: props.connection.address,
  },
  ...(props.connection.account === ''
    ? []
    : [
        {
          key: 'account',
          label: t('devices.field.account'),
          value: props.connection.account,
        },
      ]),
  ...(props.connection.interfaceName === ''
    ? []
    : [
        {
          key: 'interface',
          label: t('devices.field.interface'),
          mono: true,
          value: props.connection.interfaceName,
        },
      ]),
])

const usedProfiles = computed(() => [
  ...new Map(
    (props.connection.usedBy ?? []).map((use) => [use.profileID, use]),
  ).values(),
])

const menuItems = computed<MenuItem[]>(() => [
  { icon: 'trash', key: 'forget', label: t('devices.forget') },
])

let lastField: HTMLInputElement | null = null
const rememberField = (event: FocusEvent): void => {
  if (event.target instanceof HTMLInputElement) lastField = event.target
}
const onSave = async (): Promise<void> => {
  if (disabled.value || !dirty.value) return
  // Submitting is always possible. What would be refused is stated beside the
  // fields it is about, and focus goes to the first of them.
  if (Object.keys(problems.value).length > 0) {
    reveal.value = true
    await nextTick()
    fields.value?.focusFirstInvalid()
    return
  }
  // Read before the write: the re-read that follows replaces this card with
  // the server's own, and the message depends on what was true beforehand.
  const endedCredential =
    connectionChanged.value && props.connection.credentialStored
  const removedKey =
    props.connection.credentialKind === 'token'
      ? 'auth.token.removed'
      : 'devices.updated.credential'
  const endedDelivery = connectionChanged.value && props.connection.autoDeliver
  saving.value = true
  refusedAddress.value = false
  // The button stops saying it is working when the write ends, before focus
  // is returned: a Save that is still waiting on its own label would be passed
  // over for the fallback, though it is available again as soon as it renders.
  const saved = await keepFocus(
    async () => {
      try {
        return await props.devices.update(
          props.connection.id,
          trimmed.value.name,
          trimmed.value.address,
          trimmed.value.account,
          trimmed.value.interfaceName,
        )
      } finally {
        saving.value = false
      }
    },
    () => fields.value?.element('name'),
    lastField,
  )
  if (!saved) {
    // The service names the field it refused, so the words go beside it; a
    // refusal that names none is stated once, below.
    if (addressRefused(props.devices.failure.value)) {
      refusedAddress.value = true
      await nextTick()
      fields.value?.focus('address')
    }
    return
  }
  restore()
  notify({
    title: [
      t('devices.updated'),
      ...(endedCredential ? [t(removedKey)] : []),
      ...(endedDelivery ? [t('devices.updated.autoDelivery')] : []),
    ].join(' '),
  })
}

const onForget = async (): Promise<void> => {
  await props.devices.forget(props.connection.id)
  forgetting.value = false
}
</script>

<template>
  <!-- The address is the first parameter, in its field right below; the
       heading says what the connection is and which format it takes. -->
  <RvSection
    ref="section"
    class="connection"
    :description="targetTitle"
    :title="connection.name"
  >
    <!-- The mark stands in the heading's own line, so it keeps that line's
         centre whatever stands beneath it. -->
    <template #title>
      <RvIcon :name="targetIcon(connection.targetID)" />
      <span class="connection__name-text">{{ connection.name }}</span>
    </template>
    <template #actions>
      <RvMenu
        :disabled="disabled"
        :items="menuItems"
        :label="t('devices.menu', { name: connection.name })"
        @select="forgetting = true"
      />
    </template>

    <RvStateNotice
      v-if="!requirementsReady"
      :body="
        devices.requirementsState.value === 'loading'
          ? undefined
          : t('devices.requirements.failed.body')
      "
      :title="
        t(
          devices.requirementsState.value === 'loading'
            ? 'devices.requirements.reading'
            : 'devices.requirements.failed',
        )
      "
      :tone="devices.requirementsState.value === 'loading' ? 'busy' : 'warning'"
    >
      <template #action>
        <RvButton
          :disabled="devices.requirementsState.value === 'loading'"
          @click="devices.retryRequirements"
          ><RvIcon name="refresh" />{{ t('action.retry') }}</RvButton
        >
      </template>
    </RvStateNotice>

    <section class="connection__part">
      <h3 class="connection__part-title">{{ t('devices.parameters') }}</h3>
      <form
        v-if="requirementsReady"
        class="connection__form"
        novalidate
        @focusin="rememberField"
        @submit.prevent="onSave"
      >
        <ConnectionFields
          ref="fields"
          v-model:account="draft.account"
          v-model:address="draft.address"
          v-model:interface-name="draft.interfaceName"
          v-model:name="draft.name"
          :disabled="disabled"
          id-prefix="device-edit"
          :problems="problems"
          :refused-address="refusedAddress"
          :requirements="requirements"
          :reveal="reveal"
          :target-id="connection.targetID"
        />
        <RvStateNotice
          v-if="warning.length > 0"
          :body="warning.join(' ')"
          :title="t('devices.revoke.title')"
          tone="warning"
        />
        <div v-if="dirty || saving" class="connection__actions">
          <RvButton :disabled="!dirty || disabled" @click="restore()">{{
            t('action.cancel')
          }}</RvButton>
          <RvButton
            :disabled="!dirty || disabled"
            :loading="saving"
            :loading-label="t('action.save')"
            type="submit"
            variant="primary"
            >{{ t('action.save') }}</RvButton
          >
        </div>
      </form>
      <RvFacts v-else :items="facts" />
    </section>

    <section class="connection__part">
      <h3 class="connection__part-title">{{ t('devices.usedBy') }}</h3>
      <ul v-if="usedProfiles.length">
        <li v-for="profile in usedProfiles" :key="profile.profileID">
          <NuxtLink
            :to="`/profiles/${encodeURIComponent(profile.profileID)}#tab=outputs`"
            >{{ profile.profileName }}</NuxtLink
          >
          <span v-if="profile.archived">
            · {{ t('devices.usedBy.archived') }}</span
          >
        </li>
      </ul>
      <p v-else>{{ t('devices.usedBy.empty') }}</p>
    </section>
    <ConnectionCredential
      v-if="deployerKnown && needsAccount"
      :destination-changed="connectionChanged"
      :connection="connection"
      :devices="devices"
      :supports-token="requirements?.supportsToken === true"
      :label="passwordLabel"
    />

    <ConnectionDelivery
      v-if="connection.autoDeliver || requirementsReady"
      :destination-changed="connectionChanged"
      :connection="connection"
      :deployer-known="deployerKnown"
      :devices="devices"
      :needs-credential="needsAccount"
      :supports-token="requirements?.supportsToken === true"
    />

    <RvStateNotice
      v-if="devices.work.value === 'failed' && workBodyKey !== null"
      :body="t(workBodyKey)"
      live
      :title="t('devices.work.failed')"
      tone="failed"
    />
    <RvConfirmDialog
      :busy="devices.busy.value"
      :cancel-label="t('action.cancel')"
      :close-label="t('action.close')"
      :confirm-label="t('devices.forget')"
      :open="forgetting"
      :title="t('devices.forget.confirm', { name: connection.name })"
      @confirm="onForget"
      @update:open="$event === false && (forgetting = false)"
    >
      <!-- What forgetting ends, read from what this connection holds. -->
      <ul class="connection__consequences">
        <li v-for="key in forgetConsequences" :key="key">{{ t(key) }}</li>
      </ul>
    </RvConfirmDialog>
  </RvSection>
</template>

<style scoped>
/* The parts of a connection stand further apart than the lines inside one. */
.connection {
  --rv-section-gap: var(--rv-space-8);
}

.connection__name-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.connection__part {
  display: grid;
  gap: var(--rv-space-4);
  min-width: 0;
}

/* The heading carries the rule that separates one part of the connection from
   the next, so the parts need no surfaces of their own inside this one. */
.connection__part-title {
  padding-bottom: var(--rv-space-2);
  font-size: var(--rv-text-section);
  border-bottom: var(--rv-border-hair) solid var(--rv-color-rule);
}

.connection__form {
  display: grid;
  gap: var(--rv-space-5);
  min-width: 0;
}

.connection__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--rv-space-3);
  justify-content: flex-end;
}

.connection__consequences {
  display: grid;
  gap: var(--rv-space-2);
  padding-inline-start: var(--rv-space-5);
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
  list-style: disc;
}
</style>
