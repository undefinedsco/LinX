import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CloudRelayHttpTransport,
  HOST_TRANSPORT_MODE_LABELS,
  HOST_WEBRTC_WIRE,
  HostClientTransportRouter,
  HostRpcChunkReassembler,
  HostTransportUnavailableError,
  WebRtcDirectTransport,
  splitRpcPayloadIntoFrames,
  type HostClientTransport,
  type HostRpcRequest,
  type HostTransportTarget,
  type WebRtcDataChannelLike,
  type WebRtcPeerConnectionLike,
} from './host-session-transport'

const GATEWAY = 'https://api.undefineds.cn'
const POD_URL = 'https://id.undefineds.cn/alice/'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

class FakeDataChannel implements WebRtcDataChannelLike {
  readyState = 'connecting'
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event?: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  sent: string[] = []
  closed = false

  onSend?: (data: string) => void

  send(data: string): void {
    this.sent.push(data)
    this.onSend?.(data)
  }

  close(): void {
    this.closed = true
    this.readyState = 'closed'
  }

  triggerOpen(): void {
    this.readyState = 'open'
    this.onopen?.()
  }

  triggerMessage(data: string): void {
    this.onmessage?.({ data })
  }

  triggerClose(): void {
    this.readyState = 'closed'
    this.onclose?.()
  }
}

class FakePeerConnection implements WebRtcPeerConnectionLike {
  connectionState = 'new'
  iceConnectionState = 'new'
  onicecandidate: ((event: { candidate: RTCIceCandidateInit | null }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  dc = new FakeDataChannel()
  closed = false
  createdLabel = ''
  addedCandidates: RTCIceCandidateInit[] = []

  createDataChannel(label: string): WebRtcDataChannelLike {
    this.createdLabel = label
    return this.dc
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'v=0\r\nfake-offer\r\n' }
  }

  async setLocalDescription(): Promise<void> {
    // No-op.
  }

  async setRemoteDescription(): Promise<void> {
    // No-op.
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.addedCandidates.push(candidate)
  }

  close(): void {
    this.closed = true
    this.connectionState = 'closed'
    this.iceConnectionState = 'closed'
  }

  setIceState(state: string): void {
    this.iceConnectionState = state
    this.connectionState = state
    this.oniceconnectionstatechange?.()
    this.onconnectionstatechange?.()
  }
}

function makeTarget(fetchMock: typeof fetch, overrides: Partial<HostTransportTarget> = {}): HostTransportTarget {
  return {
    deviceId: 'dev-mini-1',
    webrtcSupported: true,
    gatewayOrigin: GATEWAY,
    podBaseUrl: POD_URL,
    session: { fetch: fetchMock },
    ...overrides,
  }
}

function makeReadMessagesReq(overrides: Partial<HostRpcRequest> = {}): HostRpcRequest {
  return {
    method: 'GET',
    path: '/api/host-sessions/codex%3Adev-mini-1%3As1/messages',
    op: 'read_messages',
    payload: { harnessId: 'codex', nativeSessionId: 's1', limit: 50 },
    ...overrides,
  }
}

describe('host-session-transport (xpod#527 wire schema)', () => {
  beforeEach(() => {
    vi.useRealTimers()
  })

  it('splits and reassembles >48 KiB UTF-8 JSON payloads with { type: "chunk", id, seq, total, data } (no base64)', () => {
    const bigText = '你好世界🚀'.repeat(12_000)
    const serialized = JSON.stringify({ type: 'rpc_response', id: 'big-1', ok: true, result: { text: bigText } })
    const byteLength = new TextEncoder().encode(serialized).byteLength
    expect(byteLength).toBeGreaterThan(HOST_WEBRTC_WIRE.CHUNK_SIZE_BYTES)

    const frames = splitRpcPayloadIntoFrames('big-1', serialized)
    expect(frames.length).toBeGreaterThan(1)
    const firstEnvelope = JSON.parse(frames[0]) as { type: string; seq: number; total: number; data: string }
    expect(firstEnvelope.type).toBe('chunk')
    expect(firstEnvelope.seq).toBe(0)
    expect(firstEnvelope.total).toBe(frames.length)
    // Raw UTF-8 slice (not base64) starts with JSON object brace.
    expect(firstEnvelope.data.startsWith('{"type":"rpc_response"')).toBe(true)

    const reassembler = new HostRpcChunkReassembler()
    let assembled: string | null = null
    for (const raw of [...frames].reverse()) {
      const frame = HOST_WEBRTC_WIRE.decodeRpcFrame(JSON.parse(raw))
      expect(frame.kind).toBe('chunk')
      if (frame.kind === 'chunk') {
        assembled = reassembler.push(frame)
      }
    }
    expect(assembled).toBe(serialized)
    expect(JSON.parse(assembled!).result.text).toBe(bigText)
  })

  it('keeps every serialized chunk frame <= 49_152 UTF-8 bytes even for worst-case 60 KiB quotes/backslashes/newlines', () => {
    const encoder = new TextEncoder()
    const escapedHeavy = '"\\\n\r\t'.repeat(12_000)
    const serialized = JSON.stringify({
      type: 'rpc_response',
      id: 'escaped-1',
      ok: true,
      result: { text: escapedHeavy },
    })
    expect(encoder.encode(serialized).byteLength).toBeGreaterThan(60 * 1024)

    const frames = splitRpcPayloadIntoFrames('escaped-1', serialized)
    expect(frames.length).toBeGreaterThan(1)
    for (const frame of frames) {
      expect(encoder.encode(frame).byteLength).toBeLessThanOrEqual(HOST_WEBRTC_WIRE.CHUNK_SIZE_BYTES)
    }

    const reassembler = new HostRpcChunkReassembler()
    let assembled: string | null = null
    for (const raw of frames) {
      const parsed = HOST_WEBRTC_WIRE.decodeRpcFrame(JSON.parse(raw))
      expect(parsed.kind).toBe('chunk')
      if (parsed.kind === 'chunk') {
        assembled = reassembler.push(parsed)
      }
    }
    expect(assembled).toBe(serialized)
    expect(JSON.parse(assembled!).result.text).toBe(escapedHeavy)
  })

  it('routes typed read_messages over WebRTC, reads hostCandidates, reuses connection, and skips relay', async () => {
    const createdPcs: FakePeerConnection[] = []
    const observedOutbound: Array<{ type: string; op: string; payload: Record<string, unknown> }> = []
    const webrtc = new WebRtcDirectTransport({
      openTimeoutMs: 2_500,
      pollIntervalMs: 10,
      createPeerConnection: () => {
        const pc = new FakePeerConnection()
        createdPcs.push(pc)
        pc.dc.onSend = (raw) => {
          const parsed = JSON.parse(raw) as { id: string; type: string; op: string; payload: Record<string, unknown> }
          observedOutbound.push(parsed)
          pc.dc.triggerMessage(JSON.stringify({
            type: 'rpc_response',
            id: parsed.id,
            ok: true,
            result: {
              messages: [{ key: 'm1', role: 'assistant', content: 'via-webrtc', createdAt: '2026-12-30T00:00:00Z' }],
            },
          }))
        }
        return pc
      },
    })
    const relaySpy = vi.fn(async () => ({ status: 200, ok: true, body: { relay: true } }))
    const relay: HostClientTransport = {
      id: 'cloud-relay-http',
      priority: 90,
      mode: 'relay',
      supports: () => true,
      request: relaySpy,
      dispose: vi.fn(),
    }
    const router = new HostClientTransportRouter([relay, webrtc])
    const modeListener = vi.fn()
    router.subscribe(modeListener)

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        return jsonResponse({ signalId: 'sig-1', deviceId: 'dev-mini-1', status: 'pending' }, 201)
      }
      if (url.includes('/webrtc/sessions/sig-1/candidates')) {
        return jsonResponse({ ok: true }, 200)
      }
      if (url.includes('/webrtc/sessions/sig-1')) {
        setTimeout(() => createdPcs[0]?.dc.triggerOpen(), 5)
        return jsonResponse({
          signalId: 'sig-1',
          deviceId: 'dev-mini-1',
          status: 'answered',
          answer: { type: 'answer', sdp: 'v=0\r\nfake-answer\r\n' },
          clientCandidates: [],
          hostCandidates: [{ candidate: 'candidate:1 1 udp 2122260223 192.168.1.5 50000 typ host' }],
        }, 200)
      }
      throw new Error(`Unexpected relay HTTP call: ${url}`)
    }) as unknown as typeof fetch

    const target = makeTarget(fetchMock)
    const first = await router.request(target, makeReadMessagesReq())
    expect(first.mode).toBe('webrtc')
    expect(HOST_TRANSPORT_MODE_LABELS[first.mode]).toBe('局域网直连')
    expect(router.getActiveMode('dev-mini-1')).toBe('webrtc')
    expect(modeListener).toHaveBeenCalledTimes(1)
    expect(createdPcs[0].createdLabel).toBe(HOST_WEBRTC_WIRE.DATA_CHANNEL_LABEL)
    expect(createdPcs[0].addedCandidates).toHaveLength(1)
    expect(observedOutbound[0]).toMatchObject({
      type: 'rpc_request',
      op: 'read_messages',
      payload: { harnessId: 'codex', nativeSessionId: 's1', limit: 50 },
    })
    expect(relaySpy).not.toHaveBeenCalled()

    const second = await router.request(target, makeReadMessagesReq())
    expect(second.mode).toBe('webrtc')
    expect(createdPcs).toHaveLength(1)
    expect(relaySpy).not.toHaveBeenCalled()

    router.dispose('dev-mini-1')
    expect(createdPcs[0].closed).toBe(true)
    expect(createdPcs[0].dc.closed).toBe(true)
    expect(createdPcs[0].dc.onmessage).toBeNull()
    expect(createdPcs[0].onicecandidate).toBeNull()
    expect(router.getActiveMode('dev-mini-1')).toBeNull()
  })

  it('skips WebRTC immediately with zero signaling calls when webrtcSupported is absent or false', async () => {
    const pcFactory = vi.fn(() => new FakePeerConnection())
    const webrtc = new WebRtcDirectTransport({ createPeerConnection: pcFactory })
    const router = new HostClientTransportRouter([webrtc, new CloudRelayHttpTransport()])

    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, sessions: [] }, 200)) as unknown as typeof fetch
    const resAbsent = await router.request(makeTarget(fetchMock, { webrtcSupported: undefined }), makeReadMessagesReq())
    const resFalse = await router.request(makeTarget(fetchMock, { webrtcSupported: false }), makeReadMessagesReq())
    expect(resAbsent.mode).toBe('relay')
    expect(resFalse.mode).toBe('relay')
    expect(HOST_TRANSPORT_MODE_LABELS[resFalse.mode]).toBe('云端中继')
    expect(pcFactory).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('maps { ok: false, error: { code, message } } domain errors straight through without relay fallback', async () => {
    const domainCases = [
      { code: 'session_busy', message: 'busy', expectedStatus: 409 },
      { code: 'invalid_request', message: 'bad', expectedStatus: 400 },
      { code: 'unsupported_op', message: 'nope', expectedStatus: 400 },
      { code: 'takeover_unsupported', message: 'no takeover', expectedStatus: 400 },
      { code: 'execution_failed', message: 'boom', expectedStatus: 500 },
    ]
    for (const domainCase of domainCases) {
      let pc!: FakePeerConnection
      const webrtc = new WebRtcDirectTransport({
        pollIntervalMs: 5,
        createPeerConnection: () => {
          pc = new FakePeerConnection()
          pc.dc.onSend = (raw) => {
            const parsed = JSON.parse(raw) as { id: string }
            pc.dc.triggerMessage(JSON.stringify({
              type: 'rpc_response',
              id: parsed.id,
              ok: false,
              error: { code: domainCase.code, message: domainCase.message },
            }))
          }
          return pc
        },
      })
      const relaySpy = vi.fn()
      const router = new HostClientTransportRouter([
        webrtc,
        {
          id: 'cloud-relay-http',
          priority: 90,
          mode: 'relay',
          supports: () => true,
          request: relaySpy,
          dispose: vi.fn(),
        },
      ])
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
          return jsonResponse({ signalId: 'sig-domain' }, 201)
        }
        setTimeout(() => pc.dc.triggerOpen(), 2)
        return jsonResponse({ status: 'answered', answer: { type: 'answer', sdp: 'v=0' }, hostCandidates: [] }, 200)
      }) as unknown as typeof fetch

      const result = await router.request(makeTarget(fetchMock), {
        method: 'POST',
        path: '/api/host-sessions/s1/continue',
        op: 'continue',
        payload: { harnessId: 'codex', nativeSessionId: 's1', prompt: 'hi', mode: 'takeover' },
      })
      expect(result.mode).toBe('webrtc')
      expect(result.response.status).toBe(domainCase.expectedStatus)
      expect(result.response.ok).toBe(false)
      expect(result.response.body).toEqual({
        error: { code: domainCase.code, message: domainCase.message },
        message: domainCase.message,
      })
      expect(relaySpy).not.toHaveBeenCalled()
      router.dispose()
    }
  })

  it('falls back to relay on <2.5s open timeout, ICE failure, and DataChannel close', async () => {
    const relaySpy = vi.fn(async () => ({ status: 200, ok: true, body: { fallback: true } }))
    const relay: HostClientTransport = {
      id: 'cloud-relay-http',
      priority: 90,
      mode: 'relay',
      supports: () => true,
      request: relaySpy,
      dispose: vi.fn(),
    }

    const timeoutPc = new FakePeerConnection()
    const timeoutRouter = new HostClientTransportRouter([
      new WebRtcDirectTransport({ openTimeoutMs: 30, pollIntervalMs: 100, createPeerConnection: () => timeoutPc }),
      relay,
    ])
    const timeoutFetch = vi.fn(async (input: RequestInfo | URL) => (
      String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)
        ? jsonResponse({ signalId: 'sig-timeout' }, 201)
        : jsonResponse({ status: 'pending', hostCandidates: [] }, 200)
    )) as unknown as typeof fetch
    const r1 = await timeoutRouter.request(makeTarget(timeoutFetch), makeReadMessagesReq())
    expect(r1.mode).toBe('relay')
    expect(timeoutPc.closed).toBe(true)

    const icePc = new FakePeerConnection()
    const iceRouter = new HostClientTransportRouter([
      new WebRtcDirectTransport({ openTimeoutMs: 2_500, pollIntervalMs: 50, createPeerConnection: () => icePc }),
      relay,
    ])
    const iceFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        setTimeout(() => icePc.setIceState('failed'), 5)
        return jsonResponse({ signalId: 'sig-ice' }, 201)
      }
      return jsonResponse({ status: 'pending', hostCandidates: [] }, 200)
    }) as unknown as typeof fetch
    const r2 = await iceRouter.request(makeTarget(iceFetch), makeReadMessagesReq())
    expect(r2.mode).toBe('relay')
    expect(icePc.closed).toBe(true)

    const closePc = new FakePeerConnection()
    closePc.dc.onSend = () => {
      setTimeout(() => closePc.dc.triggerClose(), 5)
    }
    const closeRouter = new HostClientTransportRouter([
      new WebRtcDirectTransport({ openTimeoutMs: 2_500, pollIntervalMs: 10, createPeerConnection: () => closePc }),
      relay,
    ])
    const closeFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        return jsonResponse({ signalId: 'sig-close' }, 201)
      }
      setTimeout(() => closePc.dc.triggerOpen(), 2)
      return jsonResponse({ status: 'answered', answer: { type: 'answer', sdp: 'v=0' }, hostCandidates: [] }, 200)
    }) as unknown as typeof fetch
    const r3 = await closeRouter.request(makeTarget(closeFetch), makeReadMessagesReq())
    expect(r3.mode).toBe('relay')
    expect(closePc.closed).toBe(true)
    expect(relaySpy).toHaveBeenCalledTimes(3)
    expect(new HostTransportUnavailableError('webrtc-direct', 'down').transportId).toBe('webrtc-direct')
  })

  it('handles chunked >48 KiB responses arriving over the DataChannel', async () => {
    const bigContent = '块传输验证✓'.repeat(9_000)
    let pc!: FakePeerConnection
    const webrtc = new WebRtcDirectTransport({
      pollIntervalMs: 5,
      createPeerConnection: () => {
        pc = new FakePeerConnection()
        pc.dc.onSend = (raw) => {
          const parsed = JSON.parse(raw) as { id: string }
          const full = JSON.stringify({
            type: 'rpc_response',
            id: parsed.id,
            ok: true,
            result: { messages: [{ key: 'big', role: 'assistant', content: bigContent, createdAt: '2026-12-30T00:00:00Z' }] },
          })
          const frames = splitRpcPayloadIntoFrames(parsed.id, full)
          expect(frames.length).toBeGreaterThan(1)
          for (const frame of frames) pc.dc.triggerMessage(frame)
        }
        return pc
      },
    })
    const router = new HostClientTransportRouter([webrtc, new CloudRelayHttpTransport()])
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        return jsonResponse({ signalId: 'sig-chunk' }, 201)
      }
      setTimeout(() => pc.dc.triggerOpen(), 2)
      return jsonResponse({ status: 'answered', answer: { type: 'answer', sdp: 'v=0' }, hostCandidates: [] }, 200)
    }) as unknown as typeof fetch

    const res = await router.request(makeTarget(fetchMock), makeReadMessagesReq())
    expect(res.mode).toBe('webrtc')
    expect((res.response.body as { messages: Array<{ content: string }> }).messages[0].content).toBe(bigContent)
    router.dispose()
  })

  it('aborts only caller A when A aborts during pending readyPromise without killing shared session for caller B', async () => {
    let pc!: FakePeerConnection
    const webrtc = new WebRtcDirectTransport({
      openTimeoutMs: 2_500,
      pollIntervalMs: 50,
      createPeerConnection: () => {
        pc = new FakePeerConnection()
        pc.dc.onSend = (raw) => {
          const parsed = JSON.parse(raw) as { id: string; payload: { nativeSessionId: string } }
          pc.dc.triggerMessage(JSON.stringify({
            type: 'rpc_response',
            id: parsed.id,
            ok: true,
            result: { nativeSessionId: parsed.payload.nativeSessionId },
          }))
        }
        return pc
      },
    })
    const relaySpy = vi.fn()
    const router = new HostClientTransportRouter([
      webrtc,
      {
        id: 'cloud-relay-http',
        priority: 90,
        mode: 'relay',
        supports: () => true,
        request: relaySpy,
        dispose: vi.fn(),
      },
    ])
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        return jsonResponse({ signalId: 'sig-shared' }, 201)
      }
      return jsonResponse({ status: 'pending', hostCandidates: [] }, 200)
    }) as unknown as typeof fetch

    const target = makeTarget(fetchMock)
    const abortA = new AbortController()
    const reqA = router.request(target, makeReadMessagesReq({
      payload: { harnessId: 'codex', nativeSessionId: 'a' },
      signal: abortA.signal,
    }))
    const reqB = router.request(target, makeReadMessagesReq({
      payload: { harnessId: 'codex', nativeSessionId: 'b' },
    }))

    abortA.abort()
    await expect(reqA).rejects.toMatchObject({ name: 'AbortError' })
    expect(pc.closed).toBe(false)

    pc.dc.triggerOpen()
    const resB = await reqB
    expect(resB.mode).toBe('webrtc')
    expect(resB.response.body).toEqual({ nativeSessionId: 'b' })
    expect(relaySpy).not.toHaveBeenCalled()
    router.dispose()
    expect(pc.dc.onmessage).toBeNull()
    expect(pc.onicecandidate).toBeNull()
  })

  it('fails the RPC immediately on corrupt reassembled chunk JSON instead of waiting for request timeout', async () => {
    let pc!: FakePeerConnection
    const webrtc = new WebRtcDirectTransport({
      pollIntervalMs: 5,
      requestTimeoutMs: 5_000,
      createPeerConnection: () => {
        pc = new FakePeerConnection()
        pc.dc.onSend = (raw) => {
          const parsed = JSON.parse(raw) as { id: string }
          pc.dc.triggerMessage(JSON.stringify({
            type: 'chunk',
            id: parsed.id,
            seq: 0,
            total: 1,
            data: '{not-valid-json',
          }))
        }
        return pc
      },
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)) {
        return jsonResponse({ signalId: 'sig-corrupt' }, 201)
      }
      setTimeout(() => pc.dc.triggerOpen(), 2)
      return jsonResponse({ status: 'answered', answer: { type: 'answer', sdp: 'v=0' }, hostCandidates: [] }, 200)
    }) as unknown as typeof fetch

    await expect(
      webrtc.request(makeTarget(fetchMock), makeReadMessagesReq({ id: 'corrupt-1' })),
    ).rejects.toThrow('Failed to parse reassembled WebRTC RPC JSON.')
    webrtc.dispose()
  })
})
