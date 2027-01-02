import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Headphones, LoaderCircle, Mic, MicOff, Volume2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  NATIVE_VOICE_DEFAULT_MODE,
  NATIVE_VOICE_MODE_OPTIONS,
  formatVoiceModeLabel,
  formatVoiceRouteLabel,
  getNativeVoiceBridge,
  notifyNativeVoiceDialogOpened,
  subscribeNativeVoiceEvents,
  type NativeVoiceStatusSnapshot,
  type VoiceCaptureMode,
} from '@/lib/pwa/native-voice-bridge'
import {
  useNativeVoiceGatewayConfigSync,
  type NativeVoiceGatewayConfigSyncOptions,
} from '@/modules/voice/app/use-native-voice-gateway-autoconfig'
import { markdownToSpeechText, speakText } from '../domain/speech-output'

const MAX_NATIVE_TTS_CHARS = 500

function toConciseSpokenText(markdown: string): string {
  const plain = markdownToSpeechText(markdown)
  if (plain.length <= MAX_NATIVE_TTS_CHARS) return plain
  return `${plain.slice(0, MAX_NATIVE_TTS_CHARS).trim()}…`
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: { transcript: string }
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

function recognitionConstructor(): SpeechRecognitionConstructor | null {
  const speechWindow = window as typeof window & {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null
}

export interface VoiceConversationDialogProps {
  open: boolean
  canSend: boolean
  onOpenChange: (open: boolean) => void
  onSend: (text: string) => Promise<void>
  assistantText: string
  isGenerating: boolean
  nativeGatewayAuth?: Omit<NativeVoiceGatewayConfigSyncOptions, 'active'>
}

export function VoiceConversationDialog(props: VoiceConversationDialogProps) {
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const transcriptRef = useRef('')
  const awaitingResponseRef = useRef(false)
  const observedGenerationRef = useRef(false)
  const responseBaselineRef = useRef('')
  const sendingRef = useRef(false)
  const handledSegmentIdsRef = useRef<Set<string>>(new Set())
  const assistantTextRef = useRef(props.assistantText)
  const onSendRef = useRef(props.onSend)
  const speechAbortRef = useRef<AbortController | null>(null)
  const openRef = useRef(props.open)
  const canSendRef = useRef(props.canSend)
  openRef.current = props.open
  canSendRef.current = props.canSend
  assistantTextRef.current = props.assistantText
  onSendRef.current = props.onSend

  const nativeBridge = useMemo(() => (props.open || typeof window !== 'undefined' ? getNativeVoiceBridge() : null), [props.open])
  const hasNativeBridge = nativeBridge !== null

  useNativeVoiceGatewayConfigSync({
    isLoggedIn: props.nativeGatewayAuth?.isLoggedIn ?? false,
    sessionFetch: props.nativeGatewayAuth?.sessionFetch,
    gatewayBaseUrl: props.nativeGatewayAuth?.gatewayBaseUrl ?? null,
    byokModels: props.nativeGatewayAuth?.byokModels,
    active: props.open,
    refreshLeadMs: props.nativeGatewayAuth?.refreshLeadMs,
  })

  const [listening, setListening] = useState(false)
  const [sending, setSending] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [interimTranscript, setInterimTranscript] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [nativeStatus, setNativeStatus] = useState<NativeVoiceStatusSnapshot | null>(null)
  const [selectedNativeMode, setSelectedNativeMode] = useState<VoiceCaptureMode>(NATIVE_VOICE_DEFAULT_MODE)
  const supported = hasNativeBridge || (typeof window !== 'undefined' && recognitionConstructor() !== null)

  const nativeModeRef = useRef<VoiceCaptureMode>(NATIVE_VOICE_DEFAULT_MODE)
  const selectedNativeModeRef = useRef<VoiceCaptureMode>(selectedNativeMode)
  selectedNativeModeRef.current = selectedNativeMode
  nativeModeRef.current = nativeStatus?.mode ?? selectedNativeMode

  const stopListening = useCallback((abort = false) => {
    const recognition = recognitionRef.current
    recognitionRef.current = null
    if (recognition) {
      recognition.onend = null
      if (abort) recognition.abort(); else recognition.stop()
    }
    setListening(false)
  }, [])

  const sendTranscript = useCallback(async (text: string) => {
    const normalized = text.trim()
    if (!normalized || sendingRef.current || awaitingResponseRef.current) return
    sendingRef.current = true
    setSending(true)
    setError(null)
    try {
      responseBaselineRef.current = assistantTextRef.current
      awaitingResponseRef.current = true
      observedGenerationRef.current = false
      await onSendRef.current(normalized)
      setTranscript('')
      transcriptRef.current = ''
      setInterimTranscript('')
    } catch (reason) {
      awaitingResponseRef.current = false
      observedGenerationRef.current = false
      const message = reason instanceof Error ? reason.message : ''
      setError(/sendUserMessage\(\).*thread is loading/i.test(message)
        ? '会话仍在加载，请稍候后继续说。'
        : message || '语音消息发送失败，请重试。')
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }, [])

  const handleSelectNativeMode = useCallback((mode: VoiceCaptureMode) => {
    if (!nativeBridge) return
    setSelectedNativeMode(mode)
    setError(null)
    const next = mode === 'idle' ? nativeBridge.stop() : nativeBridge.setMode(mode)
    if (next) setNativeStatus(next)
  }, [nativeBridge])

  // Native bridge lifecycle & event subscription.
  useEffect(() => {
    if (!nativeBridge || !props.open) return undefined
    notifyNativeVoiceDialogOpened()
    const unsubscribe = subscribeNativeVoiceEvents((event) => {
      setNativeStatus(event.status)
      setSpeaking(event.status.playing)
      if (event.type === 'error' && event.message) {
        setError(event.message)
      }
      if (event.type === 'transcript' && event.segment) {
        const segmentId = event.segment.id
        const text = event.segment.transcript?.trim() ?? ''
        if (!text || handledSegmentIdsRef.current.has(segmentId)) return
        handledSegmentIdsRef.current.add(segmentId)
        setTranscript(text)
        if (openRef.current && canSendRef.current) {
          void sendTranscript(text)
        }
      }
    })
    const initial = nativeBridge.getStatus()
    if (initial) {
      setNativeStatus(initial)
      if (initial.mode !== 'idle') setSelectedNativeMode(initial.mode)
      else if (props.canSend && selectedNativeModeRef.current !== 'idle') {
        const started = nativeBridge.setMode(selectedNativeModeRef.current)
        if (started) setNativeStatus(started)
      }
    }
    return () => {
      unsubscribe()
    }
  }, [nativeBridge, props.canSend, props.open, sendTranscript])

  // Stop native capture & playback whenever the dialog closes.
  useEffect(() => {
    if (!nativeBridge || props.open) return
    nativeBridge.stopSpeaking()
    nativeBridge.stop()
    setSpeaking(false)
    awaitingResponseRef.current = false
    observedGenerationRef.current = false
    handledSegmentIdsRef.current.clear()
  }, [nativeBridge, props.open])

  const startListening = useCallback(() => {
    if (hasNativeBridge) return
    const Recognition = recognitionConstructor()
    if (!Recognition || !canSendRef.current || recognitionRef.current || awaitingResponseRef.current) return
    speechAbortRef.current?.abort()
    window.speechSynthesis?.cancel()
    setSpeaking(false)
    setError(null)
    transcriptRef.current = ''
    setTranscript('')
    setInterimTranscript('')
    const recognition = new Recognition()
    recognition.lang = navigator.language || 'zh-CN'
    recognition.continuous = false
    recognition.interimResults = true
    recognition.onresult = (event) => {
      let finalText = transcriptRef.current
      let interim = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        const value = result?.[0]?.transcript ?? ''
        if (result?.isFinal) finalText += value
        else interim += value
      }
      transcriptRef.current = finalText
      setTranscript(finalText)
      setInterimTranscript(interim)
    }
    recognition.onerror = (event) => {
      if (event.error !== 'aborted' && event.error !== 'no-speech') {
        setError(event.error === 'not-allowed'
          ? '未获得麦克风权限，请在浏览器设置中允许后重试。'
          : `语音识别失败：${event.error}`)
      }
    }
    recognition.onend = () => {
      recognitionRef.current = null
      setListening(false)
      const finalText = transcriptRef.current.trim()
      if (openRef.current && canSendRef.current && finalText) void sendTranscript(finalText)
    }
    recognitionRef.current = recognition
    setListening(true)
    try {
      recognition.start()
    } catch (reason) {
      recognitionRef.current = null
      setListening(false)
      setError(reason instanceof Error ? reason.message : '无法启动语音识别。')
    }
  }, [hasNativeBridge, sendTranscript])

  useEffect(() => {
    if (hasNativeBridge) return
    if (!props.open || !props.canSend) {
      stopListening(true)
      if (!props.open) {
        speechAbortRef.current?.abort()
        window.speechSynthesis?.cancel()
        setSpeaking(false)
        awaitingResponseRef.current = false
        observedGenerationRef.current = false
      }
      return
    }
    if (supported) startListening()
  }, [hasNativeBridge, props.canSend, props.open, startListening, stopListening, supported])

  useEffect(() => {
    if (!props.open || !awaitingResponseRef.current) return
    if (props.isGenerating) {
      observedGenerationRef.current = true
      return
    }

    const hasNewResponse = Boolean(props.assistantText)
      && props.assistantText !== responseBaselineRef.current
    if (!hasNewResponse) {
      if (!observedGenerationRef.current) return
      awaitingResponseRef.current = false
      observedGenerationRef.current = false
      setError('回答生成失败，请重试。')
      return
    }

    awaitingResponseRef.current = false
    observedGenerationRef.current = false

    if (nativeBridge) {
      if (nativeModeRef.current === 'idle') return
      const spoken = toConciseSpokenText(props.assistantText)
      if (spoken) {
        setSpeaking(true)
        const next = nativeBridge.speak(spoken)
        if (next) setNativeStatus(next)
      }
      return
    }

    const controller = new AbortController()
    speechAbortRef.current = controller
    setSpeaking(true)
    void speakText(props.assistantText, controller.signal).catch((reason) => {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
        setError(reason instanceof Error ? reason.message : '回答朗读失败。')
      }
    }).finally(() => {
      if (speechAbortRef.current === controller) speechAbortRef.current = null
      setSpeaking(false)
      if (openRef.current) startListening()
    })
  }, [nativeBridge, props.assistantText, props.isGenerating, props.open, startListening])

  useEffect(() => () => {
    stopListening(true)
    speechAbortRef.current?.abort()
    window.speechSynthesis?.cancel()
    if (nativeBridge) {
      nativeBridge.stopSpeaking()
      nativeBridge.stop()
    }
  }, [nativeBridge, stopListening])

  const activeNativeMode = nativeStatus?.mode ?? selectedNativeMode
  const nativeCapturing = Boolean(nativeStatus?.capturing)
  const nativeSpeechActive = Boolean(nativeStatus?.speechActive)
  const nativeRouteLabel = nativeStatus ? formatVoiceRouteLabel(nativeStatus.inputRoute) : null
  const nativeStatusLabel = !props.canSend
    ? '正在准备会话…'
    : sending
      ? '正在发送…'
      : props.isGenerating
        ? '正在等待回答…'
        : speaking
          ? '正在朗读回答…'
          : activeNativeMode === 'idle'
            ? '已停止'
            : activeNativeMode === 'push_to_talk'
              ? (nativeSpeechActive ? '正在录音，松开发送…' : '按住下方按钮说话')
              : nativeSpeechActive
                ? '正在说话…'
                : nativeCapturing
                  ? `正在收音（${formatVoiceModeLabel(activeNativeMode)}）…`
                  : '等待收音就绪…'

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>实时语音对话</DialogTitle>
          <DialogDescription>
            {hasNativeBridge
              ? '使用手机/耳机端侧收音与回声抑制，识别完成后自动发送并播报简短回复。'
              : '识别完成后自动发送，回答完成后自动朗读，并继续聆听下一轮。'}
          </DialogDescription>
        </DialogHeader>
        {!supported ? (
          <div role="alert" className="rounded-lg border border-warning/25 bg-warning/5 p-3 text-sm">
            当前浏览器没有可用的实时语音识别 API。仍可使用输入框里的语音输入。
          </div>
        ) : hasNativeBridge && nativeBridge ? (
          <div className="space-y-4">
            <div role="group" aria-label="收音模式" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {NATIVE_VOICE_MODE_OPTIONS.map((option) => {
                const selected = activeNativeMode === option.mode
                return (
                  <Button
                    key={option.mode}
                    type="button"
                    size="sm"
                    variant={selected ? 'default' : 'outline'}
                    aria-pressed={selected}
                    className="max-md:min-h-11"
                    onClick={() => handleSelectNativeMode(option.mode)}
                  >
                    {option.label}
                  </Button>
                )
              })}
            </div>
            <div className="flex min-h-32 flex-col items-center justify-center rounded-xl border bg-muted/20 p-5 text-center">
              {!props.canSend || sending || props.isGenerating ? (
                <LoaderCircle className="mb-3 size-8 animate-spin text-primary" />
              ) : speaking ? (
                <Volume2 className="mb-3 size-8 animate-pulse text-primary" />
              ) : nativeSpeechActive ? (
                <Mic className="mb-3 size-8 animate-pulse text-primary" />
              ) : activeNativeMode === 'earphone_continuous' ? (
                <Headphones className="mb-3 size-8 text-primary" />
              ) : activeNativeMode === 'idle' ? (
                <MicOff className="mb-3 size-8 text-muted-foreground" />
              ) : (
                <Mic className="mb-3 size-8 text-primary" />
              )}
              <p className="text-sm font-medium" data-testid="native-voice-status">{nativeStatusLabel}</p>
              {nativeRouteLabel ? (
                <p className="mt-1 text-xs text-muted-foreground" data-testid="native-voice-route">
                  输入设备：{nativeRouteLabel}
                  {nativeStatus?.activeInputDeviceName ? ` · ${nativeStatus.activeInputDeviceName}` : ''}
                </p>
              ) : null}
              <p className="mt-2 max-h-24 overflow-y-auto text-sm text-muted-foreground">
                {transcript || nativeStatus?.lastTranscript || '说出你想做的事，停顿后会自动发送。'}
              </p>
            </div>
            {activeNativeMode === 'push_to_talk' ? (
              <div className="flex justify-center">
                <Button
                  type="button"
                  disabled={!props.canSend || sending || props.isGenerating}
                  className="min-h-11 min-w-40"
                  onPointerDown={() => {
                    const next = nativeBridge.beginPushToTalk()
                    if (next) setNativeStatus(next)
                  }}
                  onPointerUp={() => {
                    const next = nativeBridge.endPushToTalk()
                    if (next) setNativeStatus(next)
                  }}
                  onPointerCancel={() => {
                    const next = nativeBridge.endPushToTalk()
                    if (next) setNativeStatus(next)
                  }}
                  onPointerLeave={() => {
                    if (nativeSpeechActive) {
                      const next = nativeBridge.endPushToTalk()
                      if (next) setNativeStatus(next)
                    }
                  }}
                >
                  <Mic className="mr-2 size-4" />按住说话
                </Button>
              </div>
            ) : null}
            {nativeStatus && !nativeStatus.gatewayConfigured ? (
              <p className="text-center text-xs text-muted-foreground">
                语音转写服务未配置，请在移动客户端或网关完成配置。
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex min-h-32 flex-col items-center justify-center rounded-xl border bg-muted/20 p-5 text-center">
              {!props.canSend || sending || props.isGenerating ? <LoaderCircle className="mb-3 size-8 animate-spin text-primary" /> : speaking ? <Volume2 className="mb-3 size-8 animate-pulse text-primary" /> : listening ? <Mic className="mb-3 size-8 animate-pulse text-primary" /> : <MicOff className="mb-3 size-8 text-muted-foreground" />}
              <p className="text-sm font-medium">
                {!props.canSend ? '正在准备会话…' : sending ? '正在发送…' : props.isGenerating ? '正在等待回答…' : speaking ? '正在朗读回答…' : listening ? '正在聆听…' : '麦克风已暂停'}
              </p>
              <p className="mt-2 max-h-24 overflow-y-auto text-sm text-muted-foreground">
                {transcript || interimTranscript || (!props.canSend ? '加载完成后会自动开始聆听。' : '开始说话，停顿后会自动发送。')}
              </p>
            </div>
            <div className="flex justify-center">
              {listening ? (
                <Button type="button" variant="outline" onClick={() => stopListening(false)}><MicOff className="mr-2 size-4" />暂停聆听</Button>
              ) : (
                <Button type="button" disabled={!props.canSend || sending || props.isGenerating || speaking} onClick={startListening}><Mic className="mr-2 size-4" />继续聆听</Button>
              )}
            </div>
          </div>
        )}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>结束语音对话</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
