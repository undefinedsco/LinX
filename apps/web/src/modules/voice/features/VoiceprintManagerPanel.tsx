import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { VoiceprintRow } from '@undefineds.co/models'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import {
  checkAudioRecordingSupport,
  startAudioRecording,
  type ActiveAudioRecording,
} from '../data/audio-recorder'
import {
  createVoiceprint,
  deleteVoiceprint,
  hashAudioSampleSha256,
  listVoiceprints,
  revokeVoiceprintRecord,
  type VoiceprintDatabase,
} from '../data/voiceprint-service'
import { VoiceprintManager, type VoiceprintDraft } from '../ui/VoiceprintManager'

export interface VoiceprintManagerPanelProps {
  title?: string
  contactUri?: string | null
  contactName?: string
  defaultIsOwner?: boolean
}

export function VoiceprintManagerPanel({
  title,
  contactUri,
  contactName,
  defaultIsOwner = false,
}: VoiceprintManagerPanelProps) {
  const database = useSolidDatabase()
  const db = database.status === 'ready' ? (database.db as unknown as VoiceprintDatabase) : null
  const recordingSupport = useMemo(() => checkAudioRecordingSupport(), [])
  const activeRecordingRef = useRef<ActiveAudioRecording | null>(null)

  const isOwnerScoped = Boolean(defaultIsOwner && !contactUri)
  const allowOwnerToggle = !contactUri

  const makeEmptyDraft = useCallback((modelId = ''): VoiceprintDraft => ({
    label: '',
    modelId,
    isOwner: allowOwnerToggle ? defaultIsOwner : false,
    commandAuthorized: false,
    sampleHash: '',
    sampleCount: 1,
  }), [allowOwnerToggle, defaultIsOwner])

  const [rows, setRows] = useState<VoiceprintRow[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [draft, setDraft] = useState<VoiceprintDraft>(() => makeEmptyDraft())

  const refresh = useCallback(async () => {
    if (!db) {
      setRows([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const next = await listVoiceprints(
        db,
        contactUri
          ? { contactUri }
          : isOwnerScoped
            ? { isOwner: true }
            : undefined,
      )
      setRows(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取声纹记录失败。')
    } finally {
      setLoading(false)
    }
  }, [contactUri, db, isOwnerScoped])

  useEffect(() => {
    activeRecordingRef.current?.cancel()
    activeRecordingRef.current = null
    setRecording(false)
    setDraft(makeEmptyDraft())
  }, [contactUri, defaultIsOwner, makeEmptyDraft])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => () => {
    activeRecordingRef.current?.cancel()
    activeRecordingRef.current = null
  }, [])

  const handleStartRecording = useCallback(async () => {
    setError(null)
    try {
      const recorder = await startAudioRecording()
      activeRecordingRef.current = recorder
      setRecording(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动录音失败。')
    }
  }, [])

  const handleStopRecording = useCallback(async () => {
    const active = activeRecordingRef.current
    activeRecordingRef.current = null
    setRecording(false)
    if (!active) return
    try {
      const blob = await active.stop()
      const sampleHash = await hashAudioSampleSha256(blob)
      setDraft((prev) => ({
        ...prev,
        sampleHash,
        sampleCount: prev.sampleHash ? prev.sampleCount + 1 : 1,
      }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '处理录音样本失败。')
    }
  }, [])

  const handleFileSelected = useCallback(async (file: File) => {
    setError(null)
    try {
      const sampleHash = await hashAudioSampleSha256(file)
      setDraft((prev) => ({
        ...prev,
        label: prev.label || file.name.replace(/\.[^.]+$/, ''),
        sampleHash,
        sampleCount: prev.sampleHash ? prev.sampleCount + 1 : 1,
      }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '计算样本摘要失败。')
    }
  }, [])

  const handleCreate = useCallback(async () => {
    if (!db) {
      setError('当前 Pod 数据库尚未就绪，请稍后重试。')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const effectiveIsOwner = allowOwnerToggle ? draft.isOwner : false
      await createVoiceprint(db, {
        contactUri: contactUri ?? undefined,
        isOwner: effectiveIsOwner,
        commandAuthorized: effectiveIsOwner && draft.commandAuthorized,
        label: draft.label || undefined,
        modelId: draft.modelId,
        embeddingHash: draft.sampleHash || undefined,
        sampleCount: draft.sampleCount,
      })
      setDraft(makeEmptyDraft(draft.modelId))
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存声纹记录失败。')
    } finally {
      setSaving(false)
    }
  }, [allowOwnerToggle, contactUri, db, draft, makeEmptyDraft, refresh])

  const handleRevoke = useCallback(async (id: string) => {
    if (!db) return
    setSaving(true)
    setError(null)
    try {
      await revokeVoiceprintRecord(db, id)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '撤销声纹失败。')
    } finally {
      setSaving(false)
    }
  }, [db, refresh])

  const handleDelete = useCallback(async (id: string) => {
    if (!db) return
    setSaving(true)
    setError(null)
    try {
      await deleteVoiceprint(db, id)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除声纹失败。')
    } finally {
      setSaving(false)
    }
  }, [db, refresh])

  return (
    <VoiceprintManager
      title={title}
      contactUri={contactUri}
      contactName={contactName}
      allowOwnerToggle={allowOwnerToggle}
      rows={rows}
      loading={loading}
      saving={saving}
      error={error}
      recording={recording}
      recordingSupported={recordingSupport.supported}
      recordingUnsupportedReason={recordingSupport.reason}
      draft={draft}
      onDraftChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
      onStartRecording={() => void handleStartRecording()}
      onStopRecording={() => void handleStopRecording()}
      onFileSelected={(file) => void handleFileSelected(file)}
      onCreate={() => void handleCreate()}
      onRevoke={(id) => void handleRevoke(id)}
      onDelete={(id) => void handleDelete(id)}
    />
  )
}
