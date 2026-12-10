<script setup lang="ts">
import { computed, nextTick, ref, toRef, useTemplateRef } from 'vue'

import { useConnectionFields } from '@/features/devices/model/useConnectionFields'
import ConnectionFields from '@/features/devices/ui/ConnectionFields.vue'
import {
  registerDevice,
  saveDeviceCredential,
  enableAutoDelivery,
} from '@/shared/api/devices'
import { refusalCode } from '@/shared/api/http'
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
  close: [registeredID: string]
  bound: [id: string]
}>()
const { t, tor } = useLocale()
const { notify } = useNotify()
const { passwordLabel, problems: validate } = useConnectionFields(
  toRef(props, 'requirements'),
  toRef(props, 'targetId'),
)
const fields = useTemplateRef<InstanceType<typeof ConnectionFields>>('fields')
const draft = ref({ name: '', address: '', account: '', interfaceName: '' })
const password = ref('')
const tokenMode = ref(false)
const savedCredential = ref(false)
const automatically = ref(false)
const enabled = ref(false)
const canEnable = computed(
  () =>
    !props.requirements.needsCredential ||
    savedCredential.value ||
    (props.storeAvailable && password.value !== ''),
)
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

const submit = async (): Promise<void> => {
  if (busy.value) return
  attempted.value = true
  if (Object.keys(problems.value).length) {
    await nextTick()
    fields.value?.focusFirstInvalid()
    return
  }
  busy.value = true
  error.value = ''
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
    if (
      props.storeAvailable &&
      props.requirements.needsCredential &&
      password.value &&
      !savedCredential.value
    ) {
      const secret = password.value
      const result = await saveDeviceCredential(
        registered.value,
        secret,
        tokenMode.value ? 'token' : 'password',
      )
      password.value = ''
      savedCredential.value = true
      const check = result.verification
      if (
        check?.result === 'unverified' ||
        check?.result === 'interface_missing'
      ) {
        notify({
          title: t(
            check.result === 'unverified'
              ? 'devices.credential.check.unverified'
              : 'devices.credential.saved',
          ),
          body:
            check.result === 'interface_missing'
              ? t('devices.credential.check.interface', {
                  name: trimmed.value.interfaceName,
                })
              : tor(
                  'error.' + check.code,
                  t('devices.credential.check.failed'),
                ),
          tone: 'waiting',
        })
      }
    }
    if (automatically.value && canEnable.value && !enabled.value) {
      await enableAutoDelivery(registered.value)
      enabled.value = true
    }
    await setOutputDevice(props.outputId, registered.value)
    notify({ title: t('send.connection.bound', { name: trimmed.value.name }) })
    emit('bound', registered.value)
  } catch (reason) {
    error.value = tor(
      'error.' + refusalCode(reason),
      t('devices.work.failed.body'),
    )
  } finally {
    busy.value = false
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
      />
      <RvSwitch
        v-if="requirements.supportsToken && storeAvailable && !savedCredential"
        v-model="tokenMode"
        :label="t('auth.token.use')"
        :description="t('auth.token.source')"
        :disabled="busy"
        @update:model-value="password = ''"
      />
      <RvField
        v-if="
          requirements.needsCredential && storeAvailable && !savedCredential
        "
        input-id="send-new-secret"
        :label="tokenMode ? t('auth.token.label') : passwordLabel"
      >
        <template #default="{ describedBy }"
          ><RvTextInput
            v-model="password"
            :disabled="busy"
            input-id="send-new-secret"
            :described-by="describedBy"
            type="password"
            autocomplete="new-password"
        /></template>
      </RvField>
      <RvSwitch
        :model-value="enabled || (automatically && canEnable)"
        :disabled="busy || enabled || !canEnable"
        :label="t('devices.auto.switch')"
        @update:model-value="automatically = $event"
      />
      <RvStateNotice
        v-if="error"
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
        t('action.cancel')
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
  gap: var(--rv-space-4);
  min-width: 0;
}
</style>
