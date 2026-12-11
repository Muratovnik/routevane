<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import { useLocale } from '@/shared/i18n/useLocale'
import { useImportSources } from '../model/useImportSources'
import { FEED_EXAMPLES, MAX_MANUAL } from '../lib/importSources'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvFilePicker from '@/shared/ui/RvFilePicker.vue'
import RvSwitch from '@/shared/ui/RvSwitch.vue'
import type { ChoiceOption, SegmentOption } from '@/shared/ui/types'
import RvButton from '@/shared/ui/RvButton.vue'
import RvCombobox from '@/shared/ui/RvCombobox.vue'
import RvDialog from '@/shared/ui/RvDialog.vue'
import RvField from '@/shared/ui/RvField.vue'
import RvSegmented from '@/shared/ui/RvSegmented.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import RvTextInput from '@/shared/ui/RvTextInput.vue'
import RvTextarea from '@/shared/ui/RvTextarea.vue'

const props = defineProps<{
  busy: boolean
  categoryTitle: string | null
  createdPendingAttachment?: boolean
  error?: string
  existing: ChoiceOption[]
  open: boolean
}>()

const emit = defineEmits<{
  add: [listID: string]
  close: []
  create: [draft: { domains: string[]; title: string; urls?: string[] }]
  'retry-attachment': []
}>()

const { t } = useLocale()
const mode = ref<'create' | 'existing'>('create')
const title = ref('')
const sources = useImportSources()
const {
  links,
  entries: domains,
  snapshot,
  reading,
  fileName,
  fileNote,
  linksError,
  suggestions,
  rows,
  manual,
  checked,
  total,
} = sources
const filter = ref('')
const expanded = ref(false)
const matches = computed(() =>
  total.value.values.filter((value) =>
    value.includes(filter.value.trim().toLowerCase()),
  ),
)
const examples = computed(() =>
  FEED_EXAMPLES.filter(
    (example) => !rows.value.some((row) => row.url === example.value),
  ),
)
const hasSkipped = computed(() =>
  rows.value.some(
    ({ preview }) =>
      preview &&
      (preview.skipped > 0 || Object.keys(preview.refused).length > 0),
  ),
)
const picked = ref('')
const titleError = ref('')
const domainsError = ref('')
const pickError = ref('')

const modeValue = computed<string>({
  get: () => mode.value,
  set: (value) => {
    mode.value = value === 'existing' ? 'existing' : 'create'
    titleError.value = ''
    domainsError.value = ''
    pickError.value = ''
  },
})

const modes = computed<SegmentOption[]>(() => [
  { label: t('lists.list.flow.create'), value: 'create' },
  { label: t('lists.list.flow.existing'), value: 'existing' },
])

watch(
  () => props.open,
  (open) => {
    sources.reset()
    expanded.value = false
    filter.value = ''
    if (!open) return
    mode.value = 'create'
    title.value = ''
    domains.value = ''
    picked.value = ''
    titleError.value = ''
    domainsError.value = ''
    pickError.value = ''
  },
)

// The dialog is named for the act it is taking: the segmented choice changes
// what the form does, so it changes what the dialog says it is.
const dialogTitle = computed(() =>
  mode.value === 'existing' && !props.createdPendingAttachment
    ? t('lists.list.existing.title')
    : t('lists.list.new'),
)

watch(domains, () => {
  domainsError.value = ''
})
watch(picked, () => {
  pickError.value = ''
})
watch(title, () => {
  titleError.value = ''
})
const parsedDomains = (): string[] | null => {
  if (manual.value.invalid) {
    domainsError.value = t('listCard.new.domains.invalid', {
      line: manual.value.invalid,
    })
    return null
  }
  const values = snapshot.value ? total.value.values : manual.value.values
  if (!values.length && !rows.value.length) {
    domainsError.value = t('listCard.domains.required')
    return null
  }
  if (values.length > MAX_MANUAL) {
    domainsError.value = t('listCard.new.domains.limit')
    return null
  }
  domainsError.value = ''
  return values
}
watch([rows, snapshot], () => {
  if (domainsError.value) parsedDomains()
})

// Naming what is missing moves the keyboard to the first field that lacks it.
const focusField = async (id: string): Promise<void> => {
  await nextTick()
  document.getElementById(id)?.focus()
}

const form = useTemplateRef<HTMLFormElement>('form')
const inspect = async (): Promise<void> => {
  await sources.inspect()
  await nextTick()
  // A later row can fail below the scroll fold of a long preview.
  form.value
    ?.querySelector('[role="alert"]')
    ?.scrollIntoView({ block: 'nearest' })
}

const submit = async (): Promise<void> => {
  if (props.busy || reading.value) return
  if (mode.value === 'existing') {
    if (props.existing.length === 0) return
    if (picked.value === '') {
      pickError.value = t('lists.category.pick.required')
      await focusField('library-existing-list')
      return
    }
    emit('add', picked.value)
    return
  }
  const nextTitle = title.value.trim()
  titleError.value = nextTitle === '' ? t('listCard.title.invalid') : ''
  if (!sources.prepare()) {
    await focusField('library-list-sources')
    return
  }
  const nextDomains = parsedDomains()
  if (nextTitle === '' || nextDomains === null) {
    await focusField(
      nextTitle === '' ? 'library-list-title' : 'library-list-domains',
    )
    return
  }
  emit('create', {
    domains: nextDomains,
    title: nextTitle,
    ...(!snapshot.value && rows.value.length
      ? { urls: rows.value.map((row) => row.url) }
      : {}),
  })
}
</script>

<template>
  <RvDialog
    :close-label="t('action.close')"
    :dismissible="!busy"
    :open="open"
    :title="dialogTitle"
    variant="panel"
    @update:open="$event === false && emit('close')"
  >
    <form ref="form" class="list-sheet" @submit.prevent="submit">
      <RvSegmented
        v-if="categoryTitle !== null && !createdPendingAttachment"
        v-model="modeValue"
        :disabled="busy || reading"
        :label="t('lists.list.flow.label')"
        name="library-list-flow"
        :options="modes"
      />

      <template v-if="mode === 'create' && !createdPendingAttachment">
        <RvField
          class="list-sheet__field"
          :error="titleError"
          input-id="library-list-title"
          :label="t('listCard.title.field')"
        >
          <template #default="{ describedBy, invalid }">
            <RvTextInput
              v-model="title"
              :described-by="describedBy"
              :disabled="busy || reading"
              input-id="library-list-title"
              :invalid="invalid"
              maxlength="120"
            />
          </template>
        </RvField>

        <section class="list-sheet__sources">
          <RvField
            v-slot="{ describedBy, invalid }"
            input-id="library-list-sources"
            :label="t('import.links')"
            :error="linksError"
          >
            <RvTextarea
              v-model="links"
              input-id="library-list-sources"
              :disabled="busy || reading"
              :described-by="describedBy"
              :invalid="invalid"
              :rows="links.includes('\n') ? 4 : 2"
              mono
              placeholder="https://github.com/…/blob/main/…"
            />
          </RvField>
          <p class="list-sheet__note">{{ t('import.hint') }}</p>
          <div v-if="suggestions" class="list-sheet__suggestions">
            <p role="status" class="list-sheet__note">
              {{ t('import.choose', { line: suggestions.line }) }}
            </p>
            <RvButton
              v-for="option in suggestions.choices"
              :key="option.value"
              size="compact"
              :disabled="busy || reading"
              @click="sources.chooseFile(option.value)"
              >{{ option.label }}</RvButton
            >
          </div>
          <RvField
            v-slot="{ describedBy }"
            input-id="library-example"
            :label="t('import.examples')"
          >
            <RvCombobox
              input-id="library-example"
              :model-value="''"
              :described-by="describedBy"
              :options="examples"
              :disabled="busy || reading"
              :placeholder="t('import.exampleSearch')"
              :empty-label="t('import.empty')"
              :toggle-label="t('import.examples')"
              @update:model-value="sources.add"
            />
          </RvField>
          <template v-if="links.trim()">
            <RvButton
              class="list-sheet__inspect"
              :disabled="busy || reading"
              :loading="reading"
              @click="inspect"
              >{{
                checked && rows.length ? t('import.recheck') : t('import.check')
              }}</RvButton
            >
            <p v-if="reading" role="status" class="list-sheet__note">
              {{ t('import.checking') }}
            </p>
            <article
              v-for="row in rows"
              :key="row.url"
              class="list-sheet__source"
            >
              <div class="list-sheet__description">
                <span>{{
                  row.url.replace('https://raw.githubusercontent.com/', '')
                }}</span>
                <p v-if="row.preview" class="list-sheet__note">
                  {{
                    t('import.received', {
                      count: row.preview.values.length,
                      skipped: row.preview.skipped,
                      refused: Object.values(row.preview.refused).reduce(
                        (sum, n) => sum + n,
                        0,
                      ),
                    })
                  }}
                </p>
                <p
                  v-if="
                    row.preview === null || row.preview?.values.length === 0
                  "
                  class="list-sheet__failure"
                  role="alert"
                >
                  {{ t('import.badFeed') }}
                </p>
              </div>
              <RvButton
                :disabled="busy || reading"
                variant="quiet"
                icon-only
                :label="t('import.remove', { url: row.url })"
                @click="sources.remove(row.url)"
                ><RvIcon name="close"
              /></RvButton>
            </article>
            <p v-if="hasSkipped" class="list-sheet__note">
              {{ t('import.policy') }}
            </p>
            <RvSwitch
              v-if="rows.length"
              v-model="snapshot"
              :disabled="busy || reading"
              :label="t('import.snapshot')"
              :description="snapshot ? t('import.frozen') : t('import.live')"
            />
          </template>
        </section>
        <p class="list-sheet__note">{{ t('import.manual') }}</p>
        <RvField
          class="list-sheet__field"
          :error="domainsError"
          :info="t('listCard.new.domains.hint')"
          input-id="library-list-domains"
          :label="t('listCard.new.domains.field')"
        >
          <template #default="{ describedBy, invalid }">
            <RvTextarea
              v-model="domains"
              :rows="4"
              :described-by="describedBy"
              :disabled="busy || reading"
              input-id="library-list-domains"
              :invalid="invalid"
              mono
              :placeholder="t('listCard.new.domains.placeholder')"
            />
          </template>
        </RvField>

        <RvFilePicker
          input-id="library-import-file"
          :label="t('import.file')"
          :file-name="fileName"
          :empty-label="t('import.fileEmpty')"
          :action-label="t('import.file')"
          :disabled="busy || reading"
          accept=".txt,.lst,.bat,.json,text/plain"
          @select="sources.readFile"
        />
        <p v-if="fileNote" role="status" class="list-sheet__note">
          {{ fileNote }}
        </p>
        <section
          v-if="
            total.values.length &&
            !manual.invalid &&
            (!links.trim() || (rows.length && checked))
          "
          class="list-sheet__sources"
        >
          <RvButton
            variant="quiet"
            class="list-sheet__inspect"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
            >{{ expanded ? t('import.hide') : t('import.show') }}</RvButton
          >
          <template v-if="expanded">
            <RvField
              v-slot="{ describedBy }"
              input-id="library-import-filter"
              :label="t('import.filter')"
              ><RvTextInput
                v-model="filter"
                input-id="library-import-filter"
                :described-by="describedBy"
            /></RvField>
            <p class="list-sheet__note">
              {{
                t('import.matches', {
                  shown: Math.min(matches.length, 100),
                  count: matches.length,
                })
              }}
            </p>
            <ul class="list-sheet__preview rv-mono">
              <li v-for="value in matches.slice(0, 100)" :key="value">
                {{ value }}
              </li>
            </ul>
          </template>
        </section>
      </template>

      <template v-else-if="mode === 'existing' && !createdPendingAttachment">
        <RvField
          v-if="existing.length > 0"
          v-slot="{ describedBy, invalid }"
          class="list-sheet__field"
          :error="pickError"
          input-id="library-existing-list"
          :label="t('listPicker.column.list')"
        >
          <RvCombobox
            v-model="picked"
            :described-by="describedBy"
            :disabled="busy || reading"
            :empty-label="t('lists.category.pick.empty')"
            input-id="library-existing-list"
            :invalid="invalid"
            :options="existing"
            :placeholder="t('lists.category.pick.placeholder')"
            :toggle-label="t('lists.category.pick.toggle')"
          />
        </RvField>
        <p v-else class="list-sheet__note">
          {{ t('lists.category.pick.none') }}
        </p>
      </template>

      <RvStateNotice
        v-if="error !== undefined && error !== ''"
        :body="error"
        live
        :title="t('lists.category.failed')"
        tone="failed"
      />
    </form>
    <template #footer>
      <p
        v-if="
          mode === 'create' &&
          !createdPendingAttachment &&
          total.values.length &&
          !manual.invalid &&
          (!links.trim() || (rows.length && checked))
        "
        class="list-sheet__summary"
      >
        <strong role="status">{{
          t('import.total', {
            count: total.values.length,
            duplicates: total.duplicates,
          })
        }}</strong>
      </p>
      <RvButton :disabled="busy" variant="quiet" @click="emit('close')">
        {{ t('action.cancel') }}
      </RvButton>
      <RvButton
        :disabled="
          busy || reading || (mode === 'existing' && existing.length === 0)
        "
        :loading="busy"
        type="button"
        variant="primary"
        @click="createdPendingAttachment ? emit('retry-attachment') : submit()"
      >
        {{
          createdPendingAttachment
            ? t('lists.list.attach.retry')
            : mode === 'existing'
              ? t('lists.category.add')
              : t('lists.list.create')
        }}
      </RvButton>
    </template>
  </RvDialog>
</template>

<style scoped>
.list-sheet {
  display: grid;
  gap: var(--rv-space-5);
}

.list-sheet__summary {
  margin-inline-end: auto;
  font-size: var(--rv-text-dense);
  color: var(--rv-color-ink);
  flex: 1 1 12rem;
}

.list-sheet__field {
  max-width: var(--rv-measure-field);
}

.list-sheet__note {
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
}

.list-sheet__sources,
.list-sheet__description {
  display: grid;
  min-width: 0;
  gap: var(--rv-space-3);
  overflow-wrap: anywhere;
}

.list-sheet__description {
  gap: var(--rv-space-1);
}

.list-sheet__inspect {
  justify-self: start;
}

.list-sheet__suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--rv-space-2);
}

.list-sheet__source {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--rv-space-2);
  border-block-start: var(--rv-border-hair) solid var(--rv-color-rule);
  padding-block-start: var(--rv-space-2);
  font-size: var(--rv-text-dense);
}

.list-sheet__failure {
  color: var(--rv-color-ink);
  font-weight: 500;
}

.list-sheet__preview {
  list-style: none;
  padding: 0;
  font-size: var(--rv-text-dense);
}
</style>
