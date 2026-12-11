<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef } from 'vue'
import { localizedConsumers, type TargetOption } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'
import { targetIcon } from '@/shared/lib/targetIcon'
import RvSearchSelect from '@/shared/ui/RvSearchSelect.vue'
import type { ChoiceGroup } from '@/shared/ui/types'

const props = defineProps<{
  busy: boolean
  hiddenTargetCount?: number
  targetGroups: { kind: string; targets: TargetOption[] }[]
  targetTitle: (targetID: string, fallback: string) => string
}>()
const emit = defineEmits<{ bind: [targetID: string] }>()
const { formatConsumers, locale, t } = useLocale()
// Formats stay grouped by the kind of thing they feed: a reader looks for a
// router or an application before looking for a name.
const targetChoices = computed<ChoiceGroup[]>(() =>
  props.targetGroups.map((group) => ({
    key: group.kind,
    label: t('kind.' + group.kind),
    options: group.targets.map((target) => ({
      label: props.targetTitle(target.id, target.title),
      mono: '.' + target.fileExtension,
      note: formatConsumers(localizedConsumers(target, locale.value)),
      value: target.id,
      icon: targetIcon(target.id),
    })),
  })),
)
// With every format added, or the rest hidden in Settings, «Add format» has
// nothing to open. The control stays where it is, disabled, and the note beside
// it is its accessible description: the reason is read with the control.
const nothingToAdd = computed(() => props.targetGroups.length === 0)
const labelID = useId()
const reasonID = useId()
const addTrigger = useTemplateRef<HTMLElement>('addTrigger')

/** Brings the operator to «Add format», as the profile menu promises. */
const focusAdd = async (): Promise<void> => {
  await nextTick()
  addTrigger.value?.querySelector('button')?.focus()
}
defineExpose({ focusAdd })
</script>

<template>
  <div ref="addTrigger" class="add-format">
    <span :id="labelID" class="rv-visually-hidden">
      {{ t('outputs.add') }}
    </span>
    <span v-if="nothingToAdd" :id="reasonID" class="add-format__note">
      {{
        (props.hiddenTargetCount ?? 0) > 0
          ? t('outputs.add.hidden')
          : t('outputs.add.none')
      }}
    </span>
    <RvSearchSelect
      :described-by="nothingToAdd ? reasonID : undefined"
      :disabled="props.busy || nothingToAdd"
      :groups="targetChoices"
      :labelled-by="labelID"
      :loading="props.busy"
      model-value=""
      :placeholder="t('outputs.add')"
      size="compact"
      :trigger-label="t('outputs.add')"
      @update:model-value="emit('bind', $event)"
    />
  </div>
</template>

<style scoped>
.add-format {
  display: flex;
  flex-wrap: wrap;
  gap: var(--rv-space-2);
  align-items: center;
}

.add-format__note {
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
}
</style>
