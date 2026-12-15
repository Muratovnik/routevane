<script setup lang="ts">
import { localizedConsumers } from '@/shared/api/catalog'
import { targetIcon } from '@/shared/lib/targetIcon'
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue'

import RvComposerForm from '@/shared/ui/RvComposerForm.vue'
import RvComposer from '@/shared/ui/RvComposer.vue'
import { listIdentityLabels } from '@/entities/profile-composition/model/composition'
import {
  useCapacityLabel,
  useListLimitLabel,
} from '@/entities/profile-composition/model/forecast'
import ListPicker from '@/entities/profile-composition/ui/ListPicker.vue'
import { useCreateProfile } from '@/features/create-profile/model/useCreateProfile'
import CheckProfiles from './CheckProfiles.vue'
import { useLocale } from '@/shared/i18n/useLocale'
import { usePageGuard } from '@/shared/model/usePageGuard'
import type { ChoiceGroup } from '@/shared/ui/types'
import RvButton from '@/shared/ui/RvButton.vue'
import RvCombobox from '@/shared/ui/RvCombobox.vue'
import RvField from '@/shared/ui/RvField.vue'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import RvStatus from '@/shared/ui/RvStatus.vue'
import RvTextInput from '@/shared/ui/RvTextInput.vue'

const props = defineProps<{ initialList?: string }>()
const emit = defineEmits<{
  created: [profileID: string, targetID: string]
}>()

const { formatConsumers, formatNumber, t, tc, locale } = useLocale()
const setup = useCreateProfile(props.initialList)
const capacityLabel = useCapacityLabel()
const listLimitLabel = useListLimitLabel()
const checking = ref(false)
const unconfirmed = computed(() => setup.flowState.value === 'unconfirmed')
// Electron opens local links in this same window. Router navigation asks to
// discard any settings left in a draft when its last list disappeared.
const libraryLink = window.routevaneDesktop
  ? { to: '/lists' }
  : { href: '/lists', target: '_blank', rel: 'noopener' }
usePageGuard(
  () => setup.flowState.value === 'creating',
  () => (setup.dirty.value ? t('create.unsaved') : ''),
)

// The one quiet status line this screen already has. A forecast that first has
// to read a list's sources takes a few seconds, and saying so is better than
// numbers that appear from nowhere — it explains a wait, it gates nothing.
const stageMessage = computed(() => {
  if (setup.busy.value) return t('create.stage.creating')
  return setup.observing.value ? t('listCard.observing') : ''
})

// What the draft would weigh in this format. A format that states no bound
// says only the size; one that states a bound says the size against it.
const forecastLabel = (targetID: string): string => {
  if (!targetID) return ''
  if (setup.forecastPending.value) return t('listPicker.rules.pending')
  const forecast = setup.forecastFor(targetID)
  if (forecast === null) return ''
  if (forecast.incompleteLists?.length) return t('forecast.partial.target')
  const rules =
    forecast.maximumRules === 0
      ? tc('create.forecast.rules', forecast.projectedRules)
      : t('create.forecast.of', {
          m: formatNumber(forecast.maximumRules),
          n: formatNumber(forecast.projectedRules),
        })
  return forecast.capacityLimit
    ? `${rules} · ${capacityLabel(forecast.capacityLimit)}`
    : rules
}

const overflowing = (targetID: string): boolean => {
  if (setup.forecastPending.value) return false
  const forecast = setup.forecastFor(targetID)
  return !forecast?.incompleteLists?.length && forecast?.fits === false
}

// One line under a format's name: how it is delivered, and what this draft
// would weigh in it. A format states both before it is chosen, so the choice is
// made on the numbers rather than after them.
const targetNote = (targetID: string): string => {
  const method = setup.deployable(targetID)
    ? t('create.target.automatic')
    : t('create.target.manual')
  const forecast = forecastLabel(targetID)
  return forecast === '' ? method : `${method} · ${forecast}`
}

// Routers and applications stay named runs inside the one profile, because
// "which kind of thing is this" is still how an operator looks for it.
const targetChoices = computed<ChoiceGroup[]>(() =>
  setup.targetGroups.value.map((group) => ({
    key: group.kind,
    label: t(`kind.${group.kind}`),
    options: group.targets.map((target) => ({
      label: setup.targetTitle(target),
      mono: `.${target.fileExtension}`,
      note: [
        formatConsumers(localizedConsumers(target, locale.value)),
        targetNote(target.id),
      ]
        .filter(Boolean)
        .join(' · '),
      value: target.id,
      icon: targetIcon(target.id),
      warning: overflowing(target.id)
        ? t('create.forecast.overflow')
        : undefined,
    })),
  })),
)

// The chosen format's forecast stays on the screen after the profile closes over
// it, because it is the number the create button is judged against.
const chosenForecast = computed(() =>
  forecastLabel(setup.selectedTargetID.value),
)

const chosenTarget = computed<string>({
  get: () => setup.selectedTargetID.value,
  set: (value) => setup.setTarget(value),
})

// The refusal names a way forward when there is one, and says plainly that
// there is none when there is not.
const blockedBody = computed(() => {
  if (!setup.blocked.value) return ''
  if (setup.selectedForecast.value?.capacityLimit?.kind === 'snapshot_bytes')
    return t('forecast.capacity.reduce')
  return setup.suggestedTarget.value === null
    ? t('create.forecast.none')
    : t('create.forecast.suggest', {
        target: setup.suggestedTargetTitle.value,
      })
})

onMounted(() => {
  void setup.initialize()
})

// A format whose file cannot be built from every list says so beside the act
// that creates it: the profile is still stored, and the consequence is stated
// where the choice is made. The forecast already names the lists it could not
// weigh for this format.
const unbuildable = computed(() => {
  if (setup.forecastPending.value) return ''
  const ids = setup.selectedForecast.value?.incompleteLists ?? []
  if (ids.length === 0) return ''
  const labels = listIdentityLabels(setup.lists.value)
  return t('create.forecast.incomplete', {
    lists: ids.map((id) => labels.get(id) ?? id).join(', '),
    target: setup.selectedTargetTitle.value,
  })
})

const picker = useTemplateRef<{ focus: () => void }>('picker')

// Pressing create with something missing states each omission beside what is
// missing and moves the keyboard to the first of them, in reading order.
const focusFirstProblem = async (): Promise<void> => {
  await nextTick()
  const shown = setup.shownProblems.value
  if (shown.name) document.getElementById('create-name')?.focus()
  else if (shown.target) document.getElementById('create-target')?.focus()
  else if (shown.lists) picker.value?.focus()
}

const submit = async (): Promise<void> => {
  if (!setup.startable.value) return
  const created = await setup.create()
  if (created !== null) emit('created', created.profileID, created.targetID)
  else if (setup.listLimit.value) {
    await nextTick()
    document.getElementById('create-selection-limit')?.focus()
  } else if (unconfirmed.value || setup.flowState.value === 'failed') {
    await nextTick()
    document
      .getElementById(unconfirmed.value ? 'create-check' : 'create-failed')
      ?.focus()
  } else await focusFirstProblem()
}

const resumeDraft = async (): Promise<void> => {
  checking.value = false
  setup.resumeDraft()
  await nextTick()
  document.getElementById('create-name')?.focus()
}
</script>

<template>
  <section aria-labelledby="create-title" class="create">
    <header class="create__header">
      <h1 id="create-title" class="create__title">{{ t('create.title') }}</h1>
      <!-- A stale library is said in the header row, which grows with it, so
           the composer below keeps the standing height of its own row. -->
      <RvStateNotice
        v-if="setup.catalogRefresh.state.value === 'stale'"
        live
        :title="t('catalog.stale')"
        :body="t('catalog.stale.body')"
        tone="warning"
      >
        <template #action>
          <RvButton @click="setup.catalogRefresh.retry"
            ><RvIcon name="refresh" />{{ t('action.retry') }}</RvButton
          >
        </template>
      </RvStateNotice>
      <RvStateNotice
        v-if="setup.removedSelections.value.length"
        live
        :title="t('create.selectionRemoved')"
        tone="warning"
      >
        <p class="create__removed">
          {{ setup.removedSelections.value.join(', ') }}
        </p>
        <template #action>
          <RvButton size="compact" @click="setup.removedSelections.value = []">
            {{ t('notify.close') }}
          </RvButton>
        </template>
      </RvStateNotice>
      <RvStateNotice
        v-else-if="
          setup.catalogState.value === 'ready' &&
          setup.initialListMissing.value &&
          !setup.resolvedListIDs.value.length
        "
        live
        :title="t('create.listMissing')"
        tone="warning"
      />
    </header>

    <RvStateNotice
      v-if="setup.catalogState.value === 'loading'"
      live
      :title="t('create.catalog.loading')"
      tone="busy"
    />
    <RvStateNotice
      v-else-if="setup.catalogState.value === 'failed'"
      :body="t(`failure.${setup.catalogFailure.value}.body`)"
      live
      :title="t('create.catalog.failed')"
      tone="failed"
    >
      <template #action>
        <RvButton @click="setup.initialize"
          ><RvIcon name="refresh" />{{ t('action.retry') }}</RvButton
        >
      </template>
    </RvStateNotice>
    <RvStateNotice
      v-else-if="setup.catalogState.value === 'empty'"
      :body="t('create.catalog.empty.body')"
      live
      :title="t('create.catalog.empty')"
      tone="warning"
    >
      <template #action>
        <RvButton v-bind="libraryLink">
          <RvIcon name="library" />{{ t('create.catalog.open') }}
        </RvButton>
      </template>
    </RvStateNotice>

    <RvComposer v-else :settings-label="t('create.settings')">
      <section
        aria-labelledby="create-lists-title"
        class="create__lists"
        role="group"
      >
        <h2 id="create-lists-title" class="rv-visually-hidden">
          {{ t('create.lists') }}
        </h2>
        <div class="create__lists-body">
          <ListPicker
            ref="picker"
            v-model="setup.composition.value"
            fill
            :initial-list="props.initialList"
            :initial-priority="setup.defaultPriority.value"
            :categories="setup.categories.value"
            :disabled="setup.busy.value"
            :list-limit-reached="!!setup.listLimit.value"
            :forecast="setup.selectedForecast.value"
            :forecast-failure="
              setup.forecastFailure.value
                ? t(`forecast.failure.${setup.forecastFailure.value}`)
                : undefined
            "
            :overlap-unavailable="setup.selectedTargetID.value === ''"
            :forecast-pending="setup.forecastPending.value"
            :refreshing="setup.observing.value"
            :lists="setup.lists.value"
            :retryable="setup.selectedTargetID.value !== ''"
            @reorder="setup.setPriority"
            @refresh="setup.refreshSources"
            @retry="setup.retryForecast"
          />
        </div>
      </section>

      <template #settings>
        <RvComposerForm class="create__form" @submit.prevent="submit">
          <RvField
            v-slot="{ describedBy, invalid }"
            class="create__name"
            :error="
              setup.shownProblems.value.name ? t('create.name.required') : ''
            "
            input-id="create-name"
            :label="t('create.name')"
          >
            <RvTextInput
              :described-by="describedBy"
              :disabled="setup.busy.value"
              input-id="create-name"
              :invalid="invalid"
              maxlength="120"
              :model-value="setup.name.value"
              :placeholder="t('create.name.placeholder')"
              @update:model-value="setup.setName"
            />
          </RvField>

          <!-- The same field as the name beside it, so the two captions and
               the two controls stand on the same lines. -->
          <RvField
            v-if="setup.targets.value.length > 0"
            v-slot="{ describedBy, invalid }"
            class="create__target"
            :error="
              setup.shownProblems.value.target
                ? t('create.target.required')
                : ''
            "
            input-id="create-target"
            :label="t('create.target')"
          >
            <RvCombobox
              v-model="chosenTarget"
              :described-by="describedBy"
              :disabled="setup.busy.value"
              :empty-label="t('create.target.noMatches')"
              :groups="targetChoices"
              input-id="create-target"
              :invalid="invalid"
              :placeholder="t('create.target.placeholder')"
              :toggle-label="t('create.target.toggle')"
            />
            <p v-if="chosenForecast !== ''" class="create__forecast">
              {{ chosenForecast }}
            </p>
          </RvField>
          <RvStateNotice
            v-else
            class="create__target"
            :body="t('create.target.empty.body')"
            :title="t('create.target.empty')"
            tone="warning"
          >
            <template #action>
              <RvButton to="/settings" size="compact">{{
                t('shell.nav.settings')
              }}</RvButton>
            </template>
          </RvStateNotice>

          <!-- Above the act, and only while there is something to say: what
               the chosen format cannot take, what its file will wait for, and
               what is missing. -->
          <template #status>
            <RvStateNotice
              v-if="unconfirmed"
              :title="t('create.unconfirmed')"
              :body="t('create.unconfirmed.body')"
              live
              tone="warning"
            />
            <RvStateNotice
              v-else-if="setup.listLimit.value"
              id="create-selection-limit"
              tabindex="-1"
              :title="listLimitLabel(setup.listLimit.value)"
              :body="t('forecast.capacity.reduce')"
              live
              tone="warning"
            >
              <template v-if="setup.refreshForLimit.value" #action>
                <RvButton size="compact" @click="setup.catalogRefresh.retry">
                  {{ t('profile.priority.refresh') }}
                </RvButton>
              </template>
            </RvStateNotice>
            <RvStateNotice
              v-else-if="setup.flowState.value === 'failed'"
              id="create-failed"
              tabindex="-1"
              :body="t('create.failed.body')"
              live
              :title="t('create.failed')"
              tone="failed"
            />
            <RvStateNotice
              v-if="setup.blocked.value && !unconfirmed"
              :body="blockedBody"
              class="create__blocked"
              live
              :title="
                t('create.forecast.blocked', {
                  target: setup.selectedTargetTitle.value,
                })
              "
              tone="warning"
            >
              <template v-if="setup.suggestedTarget.value !== null" #action>
                <RvButton
                  :disabled="setup.busy.value"
                  size="compact"
                  @click="setup.setTarget(setup.suggestedTarget.value.id)"
                >
                  {{
                    t('create.forecast.switch', {
                      target: setup.suggestedTargetTitle.value,
                    })
                  }}
                </RvButton>
              </template>
            </RvStateNotice>
            <!-- Said beside the act, because it is what the act will do: the
                 profile is stored and this file waits. Creating stays open. -->
            <RvStatus
              v-if="unbuildable !== '' && !unconfirmed"
              class="create__consequence"
              role="status"
              tone="warning"
              :label="unbuildable"
            />
            <RvStatus
              v-if="setup.shownProblems.value.lists"
              class="create__consequence"
              role="alert"
              tone="failed"
              :label="t('create.lists.required')"
            />
          </template>
          <template #actions>
            <RvButton
              v-if="unconfirmed"
              id="create-check"
              block
              variant="primary"
              @click="checking = true"
              >{{ t('create.check') }}</RvButton
            >
            <RvButton
              v-else
              block
              :disabled="!setup.startable.value"
              :loading="setup.busy.value"
              type="submit"
              variant="primary"
            >
              {{ setup.busy.value ? stageMessage : t('create.submit') }}
            </RvButton>
            <p
              v-if="
                !setup.blocked.value &&
                !setup.listLimit.value &&
                !unbuildable &&
                !unconfirmed &&
                setup.targets.value.length
              "
              class="create__effect"
            >
              {{ t('create.effect') }}
            </p>
          </template>
        </RvComposerForm>
      </template>
    </RvComposer>

    <CheckProfiles
      v-if="unconfirmed"
      v-model:open="checking"
      @missing="resumeDraft"
    />
  </section>
</template>

<style scoped>
/* The composer's row is the section's standing height, taken from the window
   less the title above it. The table inside scrolls in its own frame, and in
   the docked layout the settings stack above the table within this same row,
   so the table still ends where the docked card ends. A notice in the header
   adds to the page instead of taking height out of this row. */
.create {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--rv-space-5) var(--rv-space-6);
  align-items: start;
  grid-template-rows: auto var(--rv-create-floor);
  min-height: 0;
  width: 100%;
}

.create__title {
  font-size: var(--rv-text-page);
  line-height: var(--rv-leading-tight);
  letter-spacing: var(--rv-tracking-title);
}

.create__header,
.create__lists {
  position: relative;
  min-height: 0;
  height: 100%;
  grid-column: 1;
}

.create__header {
  display: grid;
  gap: var(--rv-space-3);
}

.create__removed {
  max-height: 6lh;
  overflow: auto;
  overflow-wrap: anywhere;
}

.create__lists {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.create__lists-body {
  height: 100%;
  min-height: 0;
  min-width: 0;
}

.create__name,
.create__target {
  min-width: 0;
  max-width: var(--rv-measure-field);
}

/* The projected size sits under the field in the same register as the rest of
   the small print: it is a fact about the chosen format, not an alert. The
   refusal beside the create button is what carries the warning colour. */
.create__forecast,
.create__effect {
  color: var(--rv-color-ink-tertiary);
  font-size: var(--rv-text-meta);
  font-variant-numeric: tabular-nums;
}

.create__forecast {
  padding-top: var(--rv-space-2);
}

/* The refusal explains the disabled control beneath it, so it takes the
   reading width rather than the button's. */
.create__blocked {
  flex: 1 1 100%;
  max-width: var(--rv-measure-prose);
}

/* A statement about the act below takes a line of its own, at the form's
   start, and the buttons keep the end of the next one. */
.create__consequence {
  flex: 1 1 100%;
}

@container (width <= 54rem) {
  .create {
    --rv-picker-fill-height: auto;
    --rv-picker-fill-min: var(--rv-picker-mobile-height);
    --rv-picker-fill-max: var(--rv-picker-mobile-height);

    height: auto;
    grid-template-rows: auto;
    grid-template-columns: minmax(0, 1fr);
  }

  .create__lists,
  .create__lists-body {
    height: auto;
  }
}

@media (width <= 64rem), (height <= 36rem) {
  /* The picker caps itself at the same boundary, so the rows take the height
     their contents need rather than a share of the window. */
  .create {
    grid-template-rows: auto;
  }

  .create__lists,
  .create__lists-body {
    height: auto;
  }
}
</style>
