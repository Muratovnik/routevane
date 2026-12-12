<script setup lang="ts">
import { computed, nextTick, ref, toRef, useTemplateRef, watch } from 'vue'

import {
  addressRefused,
  passwordRefused,
  credentialRefusalKey,
} from '@/features/devices/lib/deviceFailure'
import { useConnectionFields } from '@/features/devices/model/useConnectionFields'
import { useCredentialNotice } from '@/features/devices/model/useCredentialNotice'
import ConnectionFields from '@/features/devices/ui/ConnectionFields.vue'
import {
  connectionSnapshot,
  registerDevice,
  saveDeviceCredential,
  enableAutoDelivery,
} from '@/shared/api/devices'
import { refusalCode, refusalField, RoutevaneAPIError } from '@/shared/api/http'
import { setOutputDevice } from '@/shared/api/outputs'
import type { ConnectionRequirements } from '@/shared/api/deploy'
import { useLocale } from '@/shared/i18n/useLocale'
import { useNotify } from '@/shared/model/useNotify'
import RvButton from '@/shared/ui/RvButton.vue'
import RvDialog from '@/shared/ui/RvDialog.vue'
import RvField from '@/shared/ui/RvField.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import RvSwitch from '@/shared/ui/RvSwitch.vue'
import RvTextInput from '@/shared/ui/RvTextInput.vue'

const props = defineProps<{
  outputId: string
  targetId: string
  requirements: ConnectionRequirements
  storeAvailable: boolean
}>()
const emit = defineEmits<{
  busy: [busy: boolean]
  close: [registeredID: string]
  bound: [id: string]
}>()
const { t, tor } = useLocale()
const { notify } = useNotify()
const { announceCheck } = useCredentialNotice()
const { passwordLabel, problems: validate } = useConnectionFields(
  toRef(props, 'requirements'),
  toRef(props, 'targetId'),
)
const fields = useTemplateRef<InstanceType<typeof ConnectionFields>>('fields')
const draft = ref({ name: '', address: '', account: '', interfaceName: '' })
const password = ref('')
const secretField =
  useTemplateRef<InstanceType<typeof RvTextInput>>('secretField')
const saveCredential = ref(false)
const tokenMode = ref(false)
const savedCredential = ref(false)
const canSave = computed(
  () =>
    props.requirements.needsCredential &&
    props.storeAvailable &&
    !savedCredential.value,
)
const saveRequested = computed(() => canSave.value && saveCredential.value)
const automatically = ref(false)
const enabled = ref(false)
const canEnable = computed(
  () =>
    !props.requirements.needsCredential ||
    savedCredential.value ||
    (saveRequested.value && password.value !== ''),
)
const disabledReason = computed(() => {
  if (canEnable.value) return undefined
  if (!props.storeAvailable) return t('devices.auto.noStore')
  return t(
    props.requirements.supportsToken
      ? 'auth.autoNeedsCredential'
      : 'devices.auto.needsCredential',
  )
})
const trimmed = computed(() => ({
  name: draft.value.name.trim(),
  address: draft.value.address.trim(),
  account: draft.value.account.trim(),
  interfaceName: draft.value.interfaceName.trim(),
}))
const problems = computed(() => validate(trimmed.value))
const attempted = ref(false)
const busy = ref(false)
const error = ref('')
const registered = ref('')
const refusedAddress = ref(false)
const credentialError = ref('')
watch(
  () => draft.value.address,
  () => {
    refusedAddress.value = false
  },
)
watch(
  [
    tokenMode,
    saveCredential,
    () => draft.value.address,
    () => draft.value.account,
    () => draft.value.interfaceName,
  ],
  () => {
    password.value = ''
    credentialError.value = ''
    automatically.value = false
  },
)
watch(
  password,
  () => {
    if (password.value !== '') credentialError.value = ''
    else if (!busy.value) automatically.value = false
  },
  { flush: 'sync' },
)

const valid = (): boolean => {
  attempted.value = true
  if (saveRequested.value && !password.value && !credentialError.value)
    credentialError.value = 'send.field.required'
  if (
    Object.keys(problems.value).length ||
    refusedAddress.value ||
    credentialError.value
  ) {
    void nextTick(() => {
      if (fields.value?.focusFirstInvalid()) return
      if (refusedAddress.value) fields.value?.focus('address')
      else secretField.value?.element()?.focus()
    })
    return false
  }
  return true
}

const saveAccess = async (): Promise<void> => {
  const secret = password.value
  password.value = ''
  const result = await saveDeviceCredential(
    registered.value,
    connectionSnapshot(trimmed.value),
    secret,
    tokenMode.value ? 'token' : 'password',
  )
  if (result.credentialStored === false) throw new Error('not stored')
  savedCredential.value = true
  const check = result.verification
  if (check?.result === 'unverified' || check?.result === 'interface_missing')
    announceCheck(check, tokenMode.value, trimmed.value.interfaceName)
}

const handleFailure = (
  reason: unknown,
): 'address' | 'credential' | undefined => {
  const failure = {
    status: reason instanceof RoutevaneAPIError ? reason.status : 0,
    code: refusalCode(reason),
    field: refusalField(reason),
  }
  if (!registered.value && addressRefused(failure)) {
    refusedAddress.value = true
    return 'address'
  }
  if (registered.value && failure.code === 'connection_invalid') {
    automatically.value = false
    error.value = t('devices.work.connectionInvalid')
    return undefined
  }
  if (saveRequested.value && registered.value) {
    automatically.value = false
    if (passwordRefused(failure)) {
      credentialError.value = credentialRefusalKey(failure, tokenMode.value)
      return 'credential'
    }
    error.value = t(
      tokenMode.value ? 'auth.token.saveFailed' : 'send.password.save.failed',
    )
    return 'credential'
  }
  error.value = tor('error.' + failure.code, t('devices.work.failed.body'))
  return undefined
}

const submit = async (): Promise<void> => {
  if (busy.value || !valid()) return
  busy.value = true
  emit('busy', true)
  error.value = ''
  let focus: 'address' | 'credential' | undefined
  try {
    if (!registered.value) {
      const { name, address, account, interfaceName } = trimmed.value
      const record = await registerDevice(
        props.targetId,
        name,
        address,
        account,
        interfaceName,
      )
      registered.value = record.id
    }
    if (saveRequested.value) await saveAccess()
    if (automatically.value && canEnable.value && !enabled.value) {
      await enableAutoDelivery(
        registered.value,
        connectionSnapshot(trimmed.value),
      )
      enabled.value = true
    }
    await setOutputDevice(props.outputId, registered.value)
    notify({ title: t('send.connection.bound', { name: trimmed.value.name }) })
    emit('bound', registered.value)
  } catch (reason) {
    focus = handleFailure(reason)
  } finally {
    busy.value = false
    emit('busy', false)
    await nextTick()
    if (focus === 'address') fields.value?.focus('address')
    if (focus === 'credential') secretField.value?.element()?.focus()
  }
}
</script>

<template>
  <RvDialog
    :open="true"
    variant="panel"
    :dismissible="!busy"
    :title="t('send.connection.add')"
    :close-label="t('action.close')"
    @update:open="!$event && !busy && emit('close', registered)"
  >
    <form
      id="send-new-connection"
      class="send-connection"
      novalidate
      @submit.prevent="submit"
    >
      <ConnectionFields
        ref="fields"
        v-model:name="draft.name"
        v-model:account="draft.account"
        v-model:address="draft.address"
        v-model:interface-name="draft.interfaceName"
        id-prefix="send-new"
        :target-id="targetId"
        :requirements="requirements"
        :disabled="busy || registered !== ''"
        :reveal="attempted"
        :problems="problems"
        :refused-address="refusedAddress"
      />
      <RvSwitch
        v-if="canSave && requirements.supportsToken"
        v-model="tokenMode"
        :label="t('auth.token.use')"
        :description="t('auth.token.source')"
        :disabled="busy"
      />
      <RvSwitch
        v-if="canSave"
        v-model="saveCredential"
        :label="t(tokenMode ? 'auth.token.save' : 'send.password.save')"
        :description="
          t(tokenMode ? 'auth.token.where' : 'send.password.save.consequence')
        "
        :disabled="busy"
      />
      <RvField
        v-if="saveRequested"
        input-id="send-new-secret"
        :error="credentialError ? t(credentialError) : undefined"
        :label="tokenMode ? t('auth.token.label') : passwordLabel"
      >
        <template #default="{ describedBy, invalid }"
          ><RvTextInput
            ref="secretField"
            v-model="password"
            :invalid="invalid"
            aria-required="true"
            :disabled="busy"
            input-id="send-new-secret"
            :described-by="describedBy"
            type="password"
            :autocomplete="tokenMode ? 'off' : 'new-password'"
        /></template>
      </RvField>
      <RvSwitch
        :model-value="enabled || (automatically && canEnable)"
        :disabled="busy || enabled || !canEnable"
        :description="disabledReason"
        :label="t('devices.auto.switch')"
        @update:model-value="automatically = $event"
      />
      <RvStateNotice
        v-if="error || (registered && !busy)"
        :title="
          t(registered ? 'send.connection.partial' : 'devices.work.failed')
        "
        :body="error"
        tone="failed"
        live
      />
    </form>
    <template #footer>
      <RvButton :disabled="busy" @click="emit('close', registered)">{{
        t(registered ? 'action.close' : 'action.cancel')
      }}</RvButton>
      <RvButton
        form="send-new-connection"
        type="submit"
        :loading="busy"
        variant="primary"
        >{{ t('send.connection.bind') }}</RvButton
      >
    </template>
  </RvDialog>
</template>

<style scoped>
.send-connection {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--rv-space-4);
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
