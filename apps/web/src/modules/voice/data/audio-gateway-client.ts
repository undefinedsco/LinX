/**
 * OpenAI-compatible AI Gateway audio client aligned with `xpod #460`.
 *
 * Contracts:
 * - `POST /v1/audio/transcriptions` (multipart/form-data, never sets manual boundary)
 * - `POST /v1/audio/speech` (JSON request, binary audio Blob/ArrayBuffer response)
 * - `X-Xpod-Response-Style: concise-voice` helper for chat completions
 */

import {
  CONCISE_VOICE_RESPONSE_STYLE,
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_SPEECH_INPUT_CHARS,
  MAX_SPEECH_SPEED,
  MIN_SPEECH_SPEED,
  VOICE_RESPONSE_STYLE_HEADER,
  buildVoiceRequestHeaders,
  isAudioSpeechFormat,
  type AudioSpeechFormat,
} from '../domain/voice-preferences'

export {
  CONCISE_VOICE_RESPONSE_STYLE,
  VOICE_RESPONSE_STYLE_HEADER,
  buildVoiceRequestHeaders as createConciseVoiceHeaders,
}

export interface AudioGatewayClientOptions {
  baseUrl: string
  fetchImpl?: typeof fetch
  getAuthToken?: () => string | null | undefined | Promise<string | null | undefined>
}

export interface AudioTranscriptionRequest {
  model: string
  file: Blob | File
  fileName?: string
  language?: string
  prompt?: string
  responseFormat?: 'json' | 'text' | 'srt' | 'verbose_json' | 'vtt'
  temperature?: number
  timestampGranularities?: Array<'word' | 'segment'>
}

export interface AudioTranscriptionResult {
  text: string
  raw: unknown
  contentType: string
}

export interface AudioSpeechRequest {
  model: string
  input: string
  voice?: string
  responseFormat?: AudioSpeechFormat
  speed?: number
  instructions?: string
}

export interface AudioSpeechResult {
  blob: Blob
  contentType: string
  arrayBuffer: () => Promise<ArrayBuffer>
}

export class AudioGatewayError extends Error {
  readonly status: number
  readonly retryAfter: string | null

  constructor(message: string, status: number, retryAfter: string | null = null) {
    super(message)
    this.name = 'AudioGatewayError'
    this.status = status
    this.retryAfter = retryAfter
  }
}

export interface AudioGatewayClient {
  transcribe: (
    request: AudioTranscriptionRequest,
    options?: { signal?: AbortSignal },
  ) => Promise<AudioTranscriptionResult>
  synthesize: (
    request: AudioSpeechRequest,
    options?: { signal?: AbortSignal },
  ) => Promise<AudioSpeechResult>
}

function normalizeGatewayBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new Error('Audio gateway baseUrl is required')
  }
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed
}

async function resolveAuthHeader(
  getAuthToken?: AudioGatewayClientOptions['getAuthToken'],
): Promise<string | null> {
  if (!getAuthToken) return null
  const token = (await getAuthToken())?.trim()
  if (!token) return null
  return token.startsWith('Bearer ') ? token : `Bearer ${token}`
}

async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `音频请求失败（HTTP ${response.status}）`
  const contentType = response.headers.get('content-type') ?? ''
  try {
    if (contentType.includes('application/json')) {
      const payload = await response.json() as { error?: { message?: string } | string; message?: string }
      if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim()
      if (payload.error && typeof payload.error === 'object' && typeof payload.error.message === 'string' && payload.error.message.trim()) {
        return payload.error.message.trim()
      }
      if (typeof payload.message === 'string' && payload.message.trim()) return payload.message.trim()
      return fallback
    }
    const text = (await response.text()).trim()
    return text || fallback
  } catch {
    return fallback
  }
}

function resolveDefaultFileName(file: Blob | File, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim()
  if (typeof File !== 'undefined' && file instanceof File && file.name.trim()) {
    return file.name.trim()
  }
  const type = file.type.toLowerCase()
  if (type.includes('webm')) return 'audio.webm'
  if (type.includes('ogg')) return 'audio.ogg'
  if (type.includes('mp4') || type.includes('m4a')) return 'audio.m4a'
  if (type.includes('mpeg') || type.includes('mp3')) return 'audio.mp3'
  return 'audio.wav'
}

export function createAudioGatewayClient(options: AudioGatewayClientOptions): AudioGatewayClient {
  const baseUrl = normalizeGatewayBaseUrl(options.baseUrl)
  const fetchImpl = options.fetchImpl ?? fetch

  return {
    async transcribe(request, callOptions) {
      const model = request.model.trim()
      if (!model) {
        throw new Error('请先选择 STT（语音转写）模型。')
      }
      if (request.file.size <= 0) {
        throw new Error('录音文件为空，请重新录制或选择音频文件。')
      }
      if (request.file.size > MAX_AUDIO_UPLOAD_BYTES) {
        throw new Error('音频文件超过 25 MiB 上限。')
      }

      const formData = new FormData()
      formData.append('model', model)
      formData.append('file', request.file, resolveDefaultFileName(request.file, request.fileName))

      if (request.language?.trim()) formData.append('language', request.language.trim())
      if (request.prompt?.trim()) formData.append('prompt', request.prompt.trim())
      if (request.responseFormat) formData.append('response_format', request.responseFormat)
      if (typeof request.temperature === 'number' && Number.isFinite(request.temperature)) {
        formData.append('temperature', String(request.temperature))
      }
      if (request.timestampGranularities?.length) {
        for (const entry of request.timestampGranularities) {
          formData.append('timestamp_granularities[]', entry)
        }
      }

      // Intentionally do NOT set Content-Type so the runtime writes the multipart boundary.
      const headers = new Headers()
      const auth = await resolveAuthHeader(options.getAuthToken)
      if (auth) headers.set('Authorization', auth)

      const response = await fetchImpl(`${baseUrl}/v1/audio/transcriptions`, {
        method: 'POST',
        headers,
        body: formData,
        signal: callOptions?.signal,
      })

      if (!response.ok) {
        throw new AudioGatewayError(
          await readErrorMessage(response),
          response.status,
          response.headers.get('retry-after'),
        )
      }

      const contentType = response.headers.get('content-type') ?? 'application/json'
      if (contentType.includes('application/json')) {
        const json = await response.json() as { text?: unknown }
        return {
          text: typeof json.text === 'string' ? json.text : '',
          raw: json,
          contentType,
        }
      }

      const text = await response.text()
      return { text, raw: text, contentType }
    },

    async synthesize(request, callOptions) {
      const model = request.model.trim()
      if (!model) {
        throw new Error('请先选择 TTS（语音合成）模型。')
      }
      const input = request.input.trim()
      if (!input) {
        throw new Error('合成文本不能为空。')
      }
      if (input.length > MAX_SPEECH_INPUT_CHARS) {
        throw new Error(`合成文本超过 ${MAX_SPEECH_INPUT_CHARS} 字符上限。`)
      }
      if (request.responseFormat && !isAudioSpeechFormat(request.responseFormat)) {
        throw new Error(`不支持的音频输出格式：${request.responseFormat}`)
      }
      if (
        request.speed !== undefined
        && (!Number.isFinite(request.speed) || request.speed < MIN_SPEECH_SPEED || request.speed > MAX_SPEECH_SPEED)
      ) {
        throw new Error(`语速必须在 ${MIN_SPEECH_SPEED} 到 ${MAX_SPEECH_SPEED} 之间。`)
      }

      const body: Record<string, unknown> = { model, input }
      if (request.voice?.trim()) body.voice = request.voice.trim()
      if (request.responseFormat) body.response_format = request.responseFormat
      if (request.speed !== undefined) body.speed = request.speed
      if (request.instructions?.trim()) body.instructions = request.instructions.trim()

      const headers = new Headers({ 'Content-Type': 'application/json' })
      const auth = await resolveAuthHeader(options.getAuthToken)
      if (auth) headers.set('Authorization', auth)

      const response = await fetchImpl(`${baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: callOptions?.signal,
      })

      if (!response.ok) {
        throw new AudioGatewayError(
          await readErrorMessage(response),
          response.status,
          response.headers.get('retry-after'),
        )
      }

      const contentType = response.headers.get('content-type') ?? 'audio/mpeg'
      const blob = await response.blob()
      return {
        blob,
        contentType,
        arrayBuffer: () => blob.arrayBuffer(),
      }
    },
  }
}
