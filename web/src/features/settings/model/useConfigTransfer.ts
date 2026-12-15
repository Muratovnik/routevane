import { computed, ref } from 'vue'

import {
  applyConfigTransfer,
  configTransferMaximumFileBytes,
  configTransferLimit,
  downloadConfigTransfer,
  parseConfigTransferDocument,
  previewConfigTransfer,
  type ConfigTransferApplyResult,
  type ConfigTransferDocument,
  type ConfigTransferPreview,
  type ConfigTransferLimit,
} from '@/shared/api/configTransfer'
import { RoutevaneAPIError } from '@/shared/api/http'

const maximumFileBytes = configTransferMaximumFileBytes

type TransferState = 'idle' | 'reading' | 'previewing' | 'ready' | 'failed'

type DownloadState =
  'idle' | 'downloading' | 'failed' | 'sourceMissing' | 'limitExceeded'
type ApplyState = 'idle' | 'applying' | 'failed'
type TransferFailure = 'fileType' | 'fileSize' | 'fileRead' | 'preview' | ''

export const useConfigTransfer = () => {
  const state = ref<TransferState>('idle')
  const downloadState = ref<DownloadState>('idle')
  const downloadLimit = ref<ConfigTransferLimit | null>(null)
  const applyState = ref<ApplyState>('idle')
  const document = ref<ConfigTransferDocument | null>(null)
  const fileName = ref('')
  const preview = ref<ConfigTransferPreview | null>(null)
  const applied = ref<ConfigTransferApplyResult | null>(null)
  const failure = ref<TransferFailure>('')

  // A chosen file invalidates both the answer and any promise still working on
  // the previous one. A late preview can never re-enable Apply for bytes the
  // operator has already replaced.
  let generation = 0

  const canApply = computed(
    () =>
      preview.value !== null &&
      applied.value === null &&
      state.value === 'ready' &&
      applyState.value !== 'applying',
  )

  const previewDocument = async (
    transfer: ConfigTransferDocument,
    currentGeneration: number,
  ): Promise<boolean> => {
    state.value = 'previewing'
    try {
      const nextPreview = await previewConfigTransfer(transfer)
      if (currentGeneration !== generation || document.value !== transfer)
        return false
      preview.value = nextPreview
      state.value = 'ready'
      return true
    } catch {
      if (currentGeneration !== generation || document.value !== transfer)
        return false
      failure.value = 'preview'
      state.value = 'failed'
      return false
    }
  }

  const choose = async (file: File): Promise<void> => {
    generation += 1
    const currentGeneration = generation
    preview.value = null
    applied.value = null
    applyState.value = 'idle'
    failure.value = ''
    document.value = null
    // The visible picker keeps the operator's choice while validation and
    // reading run. A failure belongs to that named file, not to an anonymous
    // state notice below an empty native control.
    fileName.value = file.name

    if (!file.name.toLowerCase().endsWith('.json')) {
      failure.value = 'fileType'
      state.value = 'failed'
      return
    }
    if (file.size > maximumFileBytes) {
      failure.value = 'fileSize'
      state.value = 'failed'
      return
    }

    state.value = 'reading'
    let parsed: ConfigTransferDocument
    try {
      const bytes = await file.arrayBuffer()
      // Keep a leading UTF-8 BOM visible to JSON validation instead of
      // silently removing bytes from the document the server would see.
      const text = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes)
      parsed = parseConfigTransferDocument(text)
    } catch {
      if (currentGeneration !== generation) return
      failure.value = 'fileRead'
      state.value = 'failed'
      return
    }
    if (currentGeneration !== generation) return
    document.value = parsed
    // Choosing a file is asking what it would import: the check starts at
    // once, under the same generation, so choosing again drops its answer.
    await previewDocument(parsed, currentGeneration)
  }

  // Checks the chosen file again after a failed check.
  const previewSelected = async (): Promise<boolean> => {
    const transfer = document.value
    if (transfer === null || state.value === 'reading') return false

    generation += 1
    preview.value = null
    applied.value = null
    failure.value = ''
    return previewDocument(transfer, generation)
  }

  const apply = async (): Promise<boolean> => {
    const currentPreview = preview.value
    const transfer = document.value
    if (
      currentPreview === null ||
      applied.value !== null ||
      transfer === null ||
      state.value !== 'ready' ||
      applyState.value === 'applying'
    )
      return false

    const currentGeneration = generation
    applyState.value = 'applying'
    try {
      const result = await applyConfigTransfer(currentPreview.digest, transfer)
      // A new file selection invalidates the preview while this request is in
      // flight. Do not let a late response claim that the replacement was
      // applied, or navigate away from the newly selected file.
      if (currentGeneration !== generation || document.value !== transfer)
        return false
      applied.value = result
      applyState.value = 'idle'
      return true
    } catch {
      if (currentGeneration !== generation || document.value !== transfer)
        return false
      applyState.value = 'failed'
      return false
    }
  }

  const download = async (): Promise<boolean> => {
    if (downloadState.value === 'downloading') return false
    downloadLimit.value = null
    downloadState.value = 'downloading'
    try {
      await downloadConfigTransfer()
      downloadState.value = 'idle'
      return true
    } catch (reason) {
      downloadLimit.value = configTransferLimit(reason)
      if (downloadLimit.value !== null) {
        downloadState.value = 'limitExceeded'
      } else if (
        reason instanceof RoutevaneAPIError &&
        reason.status === 422 &&
        reason.code === 'config_transfer_source_missing'
      ) {
        downloadState.value = 'sourceMissing'
      } else {
        downloadState.value = 'failed'
      }
      return false
    }
  }

  return {
    applied,
    apply,
    applyState,
    canApply,
    choose,
    document,
    download,
    downloadLimit,
    downloadState,
    fileName,
    failure,
    maximumFileBytes,
    preview,
    previewSelected,
    state,
  }
}
