<script setup lang="ts">
import { computed } from 'vue'
import { useGroupImport } from '../model/useGroupImport'
import type { RouterComparison, RouterGroup } from '@/shared/api/deploy'
import { useLocale } from '@/shared/i18n/useLocale'
import RvButton from '@/shared/ui/RvButton.vue'
import RvCodeBlock from '@/shared/ui/RvCodeBlock.vue'
import RvDisclosure from '@/shared/ui/RvDisclosure.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'

const props = defineProps<{
  comparison: RouterComparison
  outputId: string
  destination: string
  device: string
  busy: boolean
}>()
const emit = defineEmits<{ imported: []; busy: [value: boolean] }>()
const { t } = useLocale()
const { states, canImport, transfer } = useGroupImport(
  () => props.outputId,
  () => props.destination,
  () => props.device,
)
const transferGroup = async (group: RouterGroup) => {
  if (props.busy) return
  emit('busy', true)
  try {
    if (await transfer(group)) emit('imported')
  } finally {
    emit('busy', false)
  }
}
const flags = (group: RouterGroup) =>
  [
    group.interface,
    group.gateway,
    group.auto ? 'auto' : '',
    group.reject ? 'reject' : '',
    group.ambiguous ? t('compare.ambiguous') : '',
    group.excluded ? t('compare.excluded') : '',
  ]
    .filter(Boolean)
    .join(' · ')
const commands = computed(() =>
  props.comparison.routes.flatMap((r) =>
    r.covered && r.removal_command ? [r.removal_command] : [],
  ),
)
const routes = (covered: boolean) =>
  props.comparison.routes
    .filter((r) => r.covered === covered)
    .map((r) =>
      [r.prefix, r.interface, r.description].filter(Boolean).join(' · '),
    )
    .join('\n')
</script>
<template>
  <section class="comparison">
    <p>{{ t('compare.readOnly') }}</p>
    <p v-if="!comparison.groups.length && !comparison.routes.length">
      {{ t('compare.none') }}
    </p>
    <p v-if="comparison.groups.length">{{ t('compare.explain') }}</p>
    <article
      v-for="group in comparison.groups"
      :key="group.name"
      class="comparison__group"
    >
      <h3>{{ group.description || group.name }}</h3>
      <p>
        {{
          [group.description ? group.name : '', flags(group)]
            .filter(Boolean)
            .join(' · ')
        }}
      </p>
      <p>
        {{
          t('compare.coverage', {
            now: group.on_router,
            after: group.after_send,
            total: group.entries.length,
          })
        }}
      </p>
      <RvStateNotice
        v-if="group.reject && group.after_send < group.entries.length"
        tone="warning"
        :title="t('compare.protectionGap')"
      />
      <RvDisclosure
        v-if="group.entries.length"
        :summary="t('compare.details', { count: group.entries.length })"
      >
        <div class="comparison">
          <RvCodeBlock
            v-if="group.uncovered_on_router.length"
            :caption="t('compare.now')"
            :text="group.uncovered_on_router.join('\n')"
          />
          <RvCodeBlock
            v-if="group.uncovered_after_send.length"
            :caption="t('compare.after')"
            :text="group.uncovered_after_send.join('\n')"
          />
          <RvCodeBlock
            :caption="t('compare.all')"
            :text="group.entries.join('\n')"
          />
        </div>
      </RvDisclosure>
      <template v-if="canImport(group)">
        <RvStateNotice
          v-if="states.get(group.name) === 'saved'"
          tone="ready"
          live
          :title="t('compare.saved')"
        />
        <RvStateNotice
          v-else-if="states.get(group.name) === 'conflict'"
          tone="failed"
          live
          :title="t('compare.conflict')"
        />
        <template v-else>
          <p>
            {{ t(group.reject ? 'compare.copyProtected' : 'compare.copy') }}
          </p>
          <RvButton
            :disabled="busy"
            :loading="states.get(group.name) === 'saving'"
            @click="transferGroup(group)"
            >{{ t('compare.transfer') }}</RvButton
          >
          <RvStateNotice
            v-if="states.get(group.name) === 'failed'"
            tone="failed"
            live
            :title="t('compare.failed')"
          />
        </template>
      </template>
      <p v-else>{{ t('compare.ineligible') }}</p>
    </article>
    <template v-if="comparison.routes.length">
      <RvCodeBlock
        v-if="routes(true)"
        :caption="t('compare.covered')"
        :text="routes(true)"
      />
      <RvCodeBlock
        v-if="routes(false)"
        :caption="t('compare.missing')"
        :text="routes(false)"
      />
      <RvDisclosure v-if="commands.length" :summary="t('compare.commands')">
        <p>{{ t('compare.caution') }}</p>
        <RvCodeBlock
          :caption="t('compare.manual')"
          :text="commands.join('\n')"
        />
      </RvDisclosure>
    </template>
  </section>
</template>
<style scoped>
.comparison,
.comparison__group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--rv-space-3);
  min-width: 0;
  overflow-wrap: anywhere;
}

.comparison__group {
  padding-top: var(--rv-space-3);
  border-top: var(--rv-border-hair) solid var(--rv-color-rule);
}

.comparison__group h3 {
  font: inherit;
  font-weight: 600;
}

.comparison p {
  font-size: var(--rv-text-dense);
}
</style>
