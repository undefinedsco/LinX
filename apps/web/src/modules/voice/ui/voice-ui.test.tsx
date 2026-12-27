import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { VoiceprintRow } from '@undefineds.co/models'
import { AudioCapabilitySettingsPanel } from './AudioCapabilitySettingsPanel'
import { ConciseVoiceToggle } from './ConciseVoiceToggle'
import { VoiceprintManager } from './VoiceprintManager'

describe('ConciseVoiceToggle', () => {
  it('renders and toggles concise voice reply mode', () => {
    const onCheckedChange = vi.fn()
    render(<ConciseVoiceToggle checked={false} onCheckedChange={onCheckedChange} />)

    expect(screen.getByText('精简语音回复')).toBeInTheDocument()
    expect(screen.getByText(/X-Xpod-Response-Style: concise-voice/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: '精简语音回复' }))
    expect(onCheckedChange).toHaveBeenCalledWith(true)
  })
})

describe('AudioCapabilitySettingsPanel', () => {
  it('renders no-cloud-fallback badge, STT/TTS slots, and applies preset model id', () => {
    const onApplyPreset = vi.fn()
    render(
      <AudioCapabilitySettingsPanel
        models={[{ id: 'pod-stt-1', name: 'Pod STT', capabilities: ['speech_recognition'], enabled: true }]}
        sttModelId=""
        ttsModelId=""
        ttsVoice="alloy"
        ttsSpeed={1}
        ttsFormat="mp3"
        conciseVoiceReply={false}
        onSttModelIdChange={vi.fn()}
        onTtsModelIdChange={vi.fn()}
        onTtsVoiceChange={vi.fn()}
        onTtsSpeedChange={vi.fn()}
        onTtsFormatChange={vi.fn()}
        onConciseVoiceReplyChange={vi.fn()}
        onApplyPreset={onApplyPreset}
      />,
    )

    expect(screen.getByText('无云端免费兜底')).toBeInTheDocument()
    expect(screen.getByText('STT（语音转写）')).toBeInTheDocument()
    expect(screen.getByText('TTS（语音合成）')).toBeInTheDocument()

    const presetCard = screen.getByTestId('audio-preset-stt-whisper-large-v3-turbo')
    fireEvent.click(presetCard.querySelector('button') as HTMLButtonElement)
    expect(onApplyPreset).toHaveBeenCalledWith(expect.objectContaining({
      capability: 'speech_recognition',
      modelId: 'whisper-large-v3-turbo',
    }))
  })
})

describe('VoiceprintManager', () => {
  const sampleRow: VoiceprintRow = {
    id: 'vp-1.ttl',
    contact: 'https://example.invalid/.data/contacts/person_alice.ttl',
    isOwner: false,
    commandAuthorized: false,
    status: 'claimed',
    label: 'Alice 声纹',
    modelId: 'cam++-speaker-v1',
    embedding: null,
    embeddingDim: null,
    embeddingHash: 'abcdef1234567890',
    sampleCount: 1,
    confidence: null,
    lastMatchedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  }

  it('shows graceful degradation notice, disables command auth for non-owner, and triggers revoke/delete', () => {
    const onRevoke = vi.fn()
    const onDelete = vi.fn()
    const onCreate = vi.fn()

    render(
      <VoiceprintManager
        contactUri="https://example.invalid/.data/contacts/person_alice.ttl"
        contactName="Alice"
        rows={[sampleRow]}
        loading={false}
        saving={false}
        error={null}
        recording={false}
        recordingSupported={false}
        recordingUnsupportedReason="当前浏览器不支持 MediaRecorder 录音。"
        draft={{
          label: 'Alice 样本',
          modelId: 'cam++-speaker-v1',
          isOwner: false,
          commandAuthorized: false,
          sampleHash: '',
          sampleCount: 1,
        }}
        onDraftChange={vi.fn()}
        onStartRecording={vi.fn()}
        onStopRecording={vi.fn()}
        onFileSelected={vi.fn()}
        onCreate={onCreate}
        onRevoke={onRevoke}
        onDelete={onDelete}
      />,
    )

    expect(screen.getByText('当前浏览器不支持 MediaRecorder 录音。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '录制样本' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: '允许语音指令授权' })).toBeDisabled()
    expect(screen.queryByText(/\.data\/voiceprints/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(onRevoke).toHaveBeenCalledWith('vp-1.ttl')

    fireEvent.click(screen.getByRole('button', { name: '删除声纹 Alice 声纹' }))
    expect(onDelete).toHaveBeenCalledWith('vp-1.ttl')

    fireEvent.click(screen.getByRole('button', { name: '保存声纹记录' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('hides owner and command authorization switches when allowOwnerToggle is false', () => {
    render(
      <VoiceprintManager
        contactUri="https://example.invalid/.data/contacts/person_alice.ttl"
        contactName="Alice"
        allowOwnerToggle={false}
        rows={[]}
        loading={false}
        saving={false}
        error={null}
        recording={false}
        recordingSupported={false}
        draft={{
          label: '',
          modelId: 'cam++-speaker-v1',
          isOwner: false,
          commandAuthorized: false,
          sampleHash: '',
          sampleCount: 1,
        }}
        onDraftChange={vi.fn()}
        onStartRecording={vi.fn()}
        onStopRecording={vi.fn()}
        onFileSelected={vi.fn()}
        onCreate={vi.fn()}
        onRevoke={vi.fn()}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.queryByRole('switch', { name: '本人声纹' })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: '允许语音指令授权' })).not.toBeInTheDocument()
    expect(screen.getByText(/联系人声纹不可开启语音指令授权/)).toBeInTheDocument()
  })
})
