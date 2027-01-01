import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_VOICE_EVENT_NAME, type NativeVoiceJsProxy, type NativeVoiceStatusSnapshot } from '@/lib/pwa/native-voice-bridge'
import { VoiceConversationDialog } from './VoiceConversationDialog'

class FakeRecognition {
  static instance: FakeRecognition | null = null
  lang = ''
  continuous = false
  interimResults = false
  onresult: ((event: any) => void) | null = null
  onerror: ((event: any) => void) | null = null
  onend: (() => void) | null = null
  start = vi.fn()
  stop = vi.fn()
  abort = vi.fn()

  constructor() {
    FakeRecognition.instance = this
  }
}

afterEach(() => {
  delete (window as any).SpeechRecognition
  delete (window as any).webkitSpeechRecognition
  delete (window as any).LinxVoice
  FakeRecognition.instance = null
  vi.restoreAllMocks()
})

function makeNativeVoiceProxy(initial: Partial<NativeVoiceStatusSnapshot> = {}) {
  let state: NativeVoiceStatusSnapshot = {
    mode: 'idle',
    capturing: false,
    speechActive: false,
    playing: false,
    permission: 'granted',
    backgroundTaskActive: false,
    gatewayConfigured: true,
    hasAuthToken: true,
    inputRoute: 'bluetooth_sco',
    outputRoute: 'bluetooth_a2dp',
    bluetoothInputAvailable: true,
    bluetoothOutputAvailable: true,
    activeInputDeviceName: 'AirPods Pro',
    activeOutputDeviceName: 'AirPods Pro',
    lastRms: 0.01,
    segmentCount: 0,
    lastError: '',
    lastTranscript: '',
    ...initial,
  }
  const proxy: NativeVoiceJsProxy = {
    getStatus: vi.fn(() => JSON.stringify(state)),
    setMode: vi.fn((mode) => {
      state = { ...state, mode: mode as NativeVoiceStatusSnapshot['mode'], capturing: mode !== 'idle' }
      return JSON.stringify(state)
    }),
    startDefault: vi.fn(() => JSON.stringify(state)),
    stop: vi.fn(() => {
      state = { ...state, mode: 'idle', capturing: false, speechActive: false }
      return JSON.stringify(state)
    }),
    beginPushToTalk: vi.fn(() => {
      state = { ...state, mode: 'push_to_talk', capturing: true, speechActive: true }
      return JSON.stringify(state)
    }),
    endPushToTalk: vi.fn(() => {
      state = { ...state, speechActive: false }
      return JSON.stringify(state)
    }),
    configureGateway: vi.fn(() => JSON.stringify(state)),
    clearGatewayAuth: vi.fn(() => JSON.stringify(state)),
    speak: vi.fn(() => {
      state = { ...state, playing: true }
      return JSON.stringify(state)
    }),
    stopSpeaking: vi.fn(() => {
      state = { ...state, playing: false }
      return JSON.stringify(state)
    }),
  }
  return { proxy, getState: () => state }
}

describe('VoiceConversationDialog', () => {
  it('explains the composer dictation fallback when live recognition is unavailable', () => {
    render(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={vi.fn()} assistantText="" isGenerating={false} />)
    expect(screen.getByRole('alert')).toHaveTextContent('输入框里的语音输入')
  })

  it('automatically sends the final recognized utterance', async () => {
    ;(window as any).webkitSpeechRecognition = FakeRecognition
    const onSend = vi.fn(async () => undefined)
    render(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="" isGenerating={false} />)

    await waitFor(() => expect(FakeRecognition.instance?.start).toHaveBeenCalledOnce())
    const recognition = FakeRecognition.instance!
    act(() => {
      recognition.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: '帮我总结今天的工作' } }],
      })
      recognition.onend?.()
    })

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('帮我总结今天的工作'))
  })

  it('recovers listening when generation ends without a new assistant response', async () => {
    ;(window as any).webkitSpeechRecognition = FakeRecognition
    const onSend = vi.fn(async () => undefined)
    const { rerender } = render(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="旧回答" isGenerating={false} />)

    await waitFor(() => expect(FakeRecognition.instance?.start).toHaveBeenCalledOnce())
    const firstRecognition = FakeRecognition.instance!
    act(() => {
      firstRecognition.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: '继续测试' } }],
      })
      firstRecognition.onend?.()
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('继续测试'))

    rerender(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="旧回答" isGenerating />)
    rerender(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="旧回答" isGenerating={false} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('回答生成失败，请重试')
    act(() => screen.getByRole('button', { name: '继续聆听' }).click())
    await waitFor(() => expect(FakeRecognition.instance).not.toBe(firstRecognition))
    expect(FakeRecognition.instance?.start).toHaveBeenCalledOnce()
  })

  it('waits for the active thread before listening and sending', async () => {
    ;(window as any).webkitSpeechRecognition = FakeRecognition
    const onSend = vi.fn(async () => undefined)
    const { rerender } = render(
      <VoiceConversationDialog open canSend={false} onOpenChange={vi.fn()} onSend={onSend} assistantText="" isGenerating={false} />,
    )

    expect(FakeRecognition.instance).toBeNull()
    expect(screen.getByText('正在准备会话…')).toBeInTheDocument()

    rerender(<VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="" isGenerating={false} />)
    await waitFor(() => expect(FakeRecognition.instance?.start).toHaveBeenCalledOnce())

    const recognition = FakeRecognition.instance!
    act(() => {
      recognition.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: '会话就绪后发送' } }],
      })
      recognition.onend?.()
    })

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('会话就绪后发送'))
  })

  it('uses native window.LinxVoice modes, dedupes transcripts, invokes native speak, and stops on close', async () => {
    const { proxy, getState } = makeNativeVoiceProxy()
    ;(window as any).LinxVoice = proxy
    const onSend = vi.fn(async () => undefined)
    const { rerender } = render(
      <VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="旧回复" isGenerating={false} />,
    )

    expect(screen.getByTestId('native-voice-route')).toHaveTextContent('蓝牙耳机(SCO)')
    expect(proxy.setMode).toHaveBeenCalledWith('phone_mic_vad')

    // Switch to earphone continuous mode.
    act(() => screen.getByRole('button', { name: '耳机持续收音' }).click())
    expect(proxy.setMode).toHaveBeenCalledWith('earphone_continuous')

    // Emit the same transcript twice — only sent once.
    const eventDetail = {
      type: 'transcript',
      status: { ...getState(), lastTranscript: '帮我查明天的日程' },
      segment: {
        id: 'seg-42',
        mode: 'earphone_continuous',
        inputRoute: 'bluetooth_sco',
        durationMs: 900,
        sampleRate: 16000,
        byteLength: 28844,
        startedAtMs: 1,
        endedAtMs: 901,
        reason: 'vad_silence',
        transcript: '帮我查明天的日程',
      },
    }
    act(() => {
      window.dispatchEvent(new CustomEvent(NATIVE_VOICE_EVENT_NAME, { detail: eventDetail }))
      window.dispatchEvent(new CustomEvent(NATIVE_VOICE_EVENT_NAME, { detail: eventDetail }))
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend).toHaveBeenCalledWith('帮我查明天的日程')

    // Assistant finishes with markdown -> native speak gets plain concise text.
    rerender(
      <VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="旧回复" isGenerating />,
    )
    rerender(
      <VoiceConversationDialog open canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="**明天**有两个会。" isGenerating={false} />,
    )
    await waitFor(() => expect(proxy.speak).toHaveBeenCalledWith('明天有两个会。'))

    // Switch to push-to-talk and verify pointer handlers.
    act(() => screen.getByRole('button', { name: '按住说话' }).click())
    expect(proxy.setMode).toHaveBeenCalledWith('push_to_talk')

    // Closing stops native playback and capture.
    rerender(
      <VoiceConversationDialog open={false} canSend onOpenChange={vi.fn()} onSend={onSend} assistantText="**明天**有两个会。" isGenerating={false} />,
    )
    expect(proxy.stopSpeaking).toHaveBeenCalled()
    expect(proxy.stop).toHaveBeenCalled()
  })

  it('auto-configures window.LinxVoice when nativeGatewayAuth is provided and degrades silently on 404', async () => {
    const { proxy } = makeNativeVoiceProxy({ gatewayConfigured: false, hasAuthToken: false })
    ;(window as any).LinxVoice = proxy
    const token = 'xpod_inv_v1.dialog-token-1'
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({
        token,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        baseUrl: 'https://gw.example',
        defaultSttModel: 'linx-stt',
        defaultTtsModel: 'linx-tts',
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    )

    const { rerender } = render(
      <VoiceConversationDialog
        open
        canSend
        onOpenChange={vi.fn()}
        onSend={vi.fn()}
        assistantText=""
        isGenerating={false}
        nativeGatewayAuth={{
          isLoggedIn: true,
          sessionFetch,
          gatewayBaseUrl: 'https://gw.example',
        }}
      />,
    )

    await waitFor(() => expect(proxy.configureGateway).toHaveBeenCalledTimes(1))
    expect(JSON.parse((proxy.configureGateway as ReturnType<typeof vi.fn>).mock.calls[0][0])).toMatchObject({
      baseUrl: 'https://gw.example',
      authToken: token,
      sttModel: 'linx-stt',
      ttsModel: 'linx-tts',
    })

    // Transition to logged out clears native auth.
    rerender(
      <VoiceConversationDialog
        open
        canSend={false}
        onOpenChange={vi.fn()}
        onSend={vi.fn()}
        assistantText=""
        isGenerating={false}
        nativeGatewayAuth={{
          isLoggedIn: false,
          sessionFetch,
          gatewayBaseUrl: 'https://gw.example',
        }}
      />,
    )
    expect(proxy.clearGatewayAuth).toHaveBeenCalledTimes(1)

    // 404 from older Xpod degrades silently without throwing.
    const fallbackFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 404 }))
    rerender(
      <VoiceConversationDialog
        open
        canSend
        onOpenChange={vi.fn()}
        onSend={vi.fn()}
        assistantText=""
        isGenerating={false}
        nativeGatewayAuth={{
          isLoggedIn: true,
          sessionFetch: fallbackFetch,
          gatewayBaseUrl: 'https://gw.example',
        }}
      />,
    )
    await waitFor(() => expect(fallbackFetch).toHaveBeenCalledTimes(1))
    expect(proxy.configureGateway).toHaveBeenCalledTimes(1)
  })
})
