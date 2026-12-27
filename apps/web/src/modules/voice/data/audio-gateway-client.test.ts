import { describe, expect, it, vi } from 'vitest'
import {
  AudioGatewayError,
  CONCISE_VOICE_RESPONSE_STYLE,
  VOICE_RESPONSE_STYLE_HEADER,
  createAudioGatewayClient,
  createConciseVoiceHeaders,
} from './audio-gateway-client'
import { MAX_AUDIO_UPLOAD_BYTES, MAX_SPEECH_INPUT_CHARS } from '../domain/voice-preferences'

describe('createAudioGatewayClient', () => {
  it('sends multipart FormData to /v1/audio/transcriptions without manual Content-Type boundary', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ text: '你好世界' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const client = createAudioGatewayClient({
      baseUrl: 'http://localhost:3000/v1/',
      fetchImpl: fetchMock,
      getAuthToken: () => 'test-token',
    })

    const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.wav', { type: 'audio/wav' })
    const result = await client.transcribe({
      model: 'openai/whisper-1',
      file,
      language: 'zh',
      responseFormat: 'json',
      temperature: 0,
      timestampGranularities: ['segment'],
    })

    expect(result.text).toBe('你好世界')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://localhost:3000/v1/audio/transcriptions')
    expect(init?.method).toBe('POST')

    const headers = init?.headers as Headers
    expect(headers.get('Authorization')).toBe('Bearer test-token')
    expect(headers.has('Content-Type')).toBe(false)

    const body = init?.body as FormData
    expect(body).toBeInstanceOf(FormData)
    expect(body.get('model')).toBe('openai/whisper-1')
    expect(body.get('language')).toBe('zh')
    expect(body.get('response_format')).toBe('json')
    expect(body.get('temperature')).toBe('0')
    expect(body.get('timestamp_granularities[]')).toBe('segment')
    const uploaded = body.get('file') as File
    expect(uploaded.name).toBe('sample.wav')
    expect(uploaded.size).toBe(4)
  })

  it('handles plain-text transcription responses and surfaces structured errors', async () => {
    const fetchText = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('plain transcript', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    )
    const textClient = createAudioGatewayClient({ baseUrl: 'http://localhost:3000', fetchImpl: fetchText })
    const textResult = await textClient.transcribe({
      model: 'whisper-large-v3-turbo',
      file: new Blob([new Uint8Array([9, 8])], { type: 'audio/webm' }),
      responseFormat: 'text',
    })
    expect(textResult.text).toBe('plain transcript')

    const fetchErr = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '12' },
      }),
    )
    const errClient = createAudioGatewayClient({ baseUrl: 'http://localhost:3000', fetchImpl: fetchErr })
    await expect(errClient.transcribe({
      model: 'whisper-1',
      file: new Blob([new Uint8Array([1])]),
    })).rejects.toMatchObject<Partial<AudioGatewayError>>({
      name: 'AudioGatewayError',
      status: 429,
      message: 'rate limited',
      retryAfter: '12',
    })
  })

  it('rejects empty or oversized audio uploads before fetching', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createAudioGatewayClient({ baseUrl: 'http://localhost:3000', fetchImpl: fetchMock })

    await expect(client.transcribe({ model: 'whisper-1', file: new Blob([]) })).rejects.toThrow('空')
    await expect(client.transcribe({
      model: 'whisper-1',
      file: new Blob([new Uint8Array(MAX_AUDIO_UPLOAD_BYTES + 1)]),
    })).rejects.toThrow('25 MiB')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts JSON to /v1/audio/speech and returns binary audio Blob/ArrayBuffer', async () => {
    const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04])
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(audioBytes, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      }),
    )

    const client = createAudioGatewayClient({
      baseUrl: 'http://localhost:3000',
      fetchImpl: fetchMock,
      getAuthToken: () => 'Bearer already-prefixed',
    })

    const result = await client.synthesize({
      model: 'openai/tts-1',
      input: '收到，马上处理。',
      voice: 'alloy',
      responseFormat: 'mp3',
      speed: 1.1,
      instructions: '简洁自然',
    })

    expect(result.contentType).toBe('audio/mpeg')
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(audioBytes)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://localhost:3000/v1/audio/speech')
    expect(init?.method).toBe('POST')
    expect((init?.headers as Headers).get('Content-Type')).toBe('application/json')
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer already-prefixed')
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'openai/tts-1',
      input: '收到，马上处理。',
      voice: 'alloy',
      response_format: 'mp3',
      speed: 1.1,
      instructions: '简洁自然',
    })
  })

  it('validates speech input length and speed bounds', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    const client = createAudioGatewayClient({ baseUrl: 'http://localhost:3000', fetchImpl: fetchMock })

    await expect(client.synthesize({ model: 'tts-1', input: '   ' })).rejects.toThrow('不能为空')
    await expect(client.synthesize({ model: 'tts-1', input: 'a'.repeat(MAX_SPEECH_INPUT_CHARS + 1) })).rejects.toThrow('4096')
    await expect(client.synthesize({ model: 'tts-1', input: 'hi', speed: 5 })).rejects.toThrow('语速')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('exports concise-voice header helper matching xpod #460', () => {
    expect(createConciseVoiceHeaders(true).get(VOICE_RESPONSE_STYLE_HEADER)).toBe(CONCISE_VOICE_RESPONSE_STYLE)
    expect(createConciseVoiceHeaders(false).has(VOICE_RESPONSE_STYLE_HEADER)).toBe(false)
  })
})
