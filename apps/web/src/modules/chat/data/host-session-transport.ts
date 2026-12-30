/**
 * Orthogonal browser-side transport router for zero-Pod host sessions.
 *
 * Mirrors `undefinedsco/xpod` Track K1 with pluggable transports ordered by
 * ascending priority:
 * - `WebRtcDirectTransport` (priority 10, mode `'webrtc'`): tried ONLY when
 *   the target device advertises `webrtcSupported: true`.
 * - `CloudRelayHttpTransport` (priority 90, mode `'relay'`): default HTTP
 *   relay wrapper with zero behavior change.
 *
 * All K1 signaling paths, DataChannel label, chunk framing, and JSON field
 * names are isolated in `HOST_WEBRTC_WIRE` so aligning final field names with
 * `xpod` K1 is a single-place diff.
 */

import type { Session } from '@inrupt/solid-client-authn-browser'

export type HostTransportMode = 'webrtc' | 'relay'

export const HOST_TRANSPORT_MODE_LABELS: Readonly<Record<HostTransportMode, string>> = {
  webrtc: '局域网直连',
  relay: '云端中继',
}

/**
 * Single centralized wire-shape specification for `xpod` Track K1 WebRTC RPC.
 * Assumptions marked clearly pending final K1 confirmation:
 * - Signaling create: `POST /api/host-sessions/webrtc/sessions` -> `{ signalId, iceServers? }`
 * - Signaling poll:   `GET /api/host-sessions/webrtc/sessions/:signalId` -> `{ status?, answer?, candidates? }`
 * - Trickle ICE:      `POST /api/host-sessions/webrtc/sessions/:signalId/candidates` -> `{ candidate }`
 * - DC RPC request:   `{ type: 'rpc_request', id, method, path, query?, headers?, body? }`
 * - DC RPC response:  `{ type: 'rpc_response', id, status, headers?, body }`
 * - Chunk frame:      `{ type: 'rpc_chunk', id, index, total, data }` (base64 UTF-8 bytes, 48 KiB slices)
 */
export const HOST_WEBRTC_WIRE = {
  DATA_CHANNEL_LABEL: 'xpod-host-rpc',
  OPEN_TIMEOUT_MS: 2_500,
  IDLE_TTL_MS: 5 * 60 * 1_000,
  CHUNK_SIZE_BYTES: 48 * 1024,
  SIGNAL_POLL_INTERVAL_MS: 120,
  PARTIAL_REASSEMBLY_TTL_MS: 30_000,
  SIGNAL_CREATE_PATH: '/api/host-sessions/webrtc/sessions',
  signalDetailPath: (signalId: string) =>
    `/api/host-sessions/webrtc/sessions/${encodeURIComponent(signalId)}`,
  signalCandidatesPath: (signalId: string) =>
    `/api/host-sessions/webrtc/sessions/${encodeURIComponent(signalId)}/candidates`,
  encodeSignalCreateBody: (deviceId: string, offer: RTCSessionDescriptionInit) => ({
    deviceId,
    offer: {
      type: offer.type,
      sdp: offer.sdp,
    },
  }),
  parseSignalCreateResponse: (payload: Record<string, unknown> | null): {
    signalId: string | null
    iceServers?: RTCIceServer[]
  } => {
    const signalId = typeof payload?.signalId === 'string' && payload.signalId.trim()
      ? payload.signalId.trim()
      : null
    const iceServers = Array.isArray(payload?.iceServers)
      ? payload.iceServers as RTCIceServer[]
      : undefined
    return { signalId, ...(iceServers ? { iceServers } : {}) }
  },
  parseSignalPollResponse: (payload: Record<string, unknown> | null): {
    status: string
    answer: RTCSessionDescriptionInit | null
    candidates: RTCIceCandidateInit[]
  } => {
    const rawAnswer = payload?.answer
    const answer = rawAnswer && typeof rawAnswer === 'object' && typeof (rawAnswer as RTCSessionDescriptionInit).sdp === 'string'
      ? {
          type: ((rawAnswer as RTCSessionDescriptionInit).type || 'answer') as RTCSdpType,
          sdp: (rawAnswer as RTCSessionDescriptionInit).sdp,
        }
      : null
    const rawCandidates = Array.isArray(payload?.candidates) ? payload.candidates : []
    const candidates = rawCandidates.filter((item): item is RTCIceCandidateInit => Boolean(
      item && typeof item === 'object' && typeof (item as RTCIceCandidateInit).candidate === 'string',
    ))
    return {
      status: typeof payload?.status === 'string' ? payload.status : '',
      answer,
      candidates,
    }
  },
  serializeCandidate: (candidate: RTCIceCandidateInit) => ({ candidate }),
  encodeRpcRequest: (id: string, req: HostRpcRequest) => ({
    type: 'rpc_request' as const,
    id,
    method: req.method,
    path: req.path,
    ...(req.query ? { query: req.query } : {}),
    ...(req.headers ? { headers: req.headers } : {}),
    ...(req.body !== undefined ? { body: req.body } : {}),
  }),
  decodeRpcFrame: (raw: unknown):
    | { kind: 'chunk'; id: string; index: number; total: number; data: string }
    | { kind: 'response'; id: string; response: HostRpcResponse }
    | { kind: 'unknown' } => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'unknown' }
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id) return { kind: 'unknown' }
    if (
      record.type === 'rpc_chunk'
      && typeof record.index === 'number'
      && typeof record.total === 'number'
      && Number.isInteger(record.index)
      && Number.isInteger(record.total)
      && record.total > 0
      && record.index >= 0
      && record.index < record.total
      && typeof record.data === 'string'
    ) {
      return {
        kind: 'chunk',
        id,
        index: record.index,
        total: record.total,
        data: record.data,
      }
    }
    if (record.type === 'rpc_response' && typeof record.status === 'number') {
      const status = record.status
      const headers = record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)
        ? record.headers as Record<string, string>
        : undefined
      return {
        kind: 'response',
        id,
        response: {
          status,
          ok: status >= 200 && status < 300,
          ...(headers ? { headers } : {}),
          body: record.body ?? null,
        },
      }
    }
    return { kind: 'unknown' }
  },
  encodeChunkFrame: (id: string, index: number, total: number, data: string) => ({
    type: 'rpc_chunk' as const,
    id,
    index,
    total,
    data,
  }),
}

export interface HostTransportTarget {
  deviceId: string
  webrtcSupported?: boolean
  gatewayOrigin: string
  podBaseUrl: string
  session: Pick<Session, 'fetch'>
  iceServers?: RTCIceServer[]
}

export interface HostRpcRequest {
  id?: string
  method: 'GET' | 'POST'
  path: string
  query?: Record<string, string | undefined>
  headers?: Record<string, string>
  body?: unknown
  signal?: AbortSignal
}

export interface HostRpcResponse {
  status: number
  ok: boolean
  headers?: Record<string, string>
  body: unknown
}

export interface HostClientTransport {
  readonly id: string
  readonly priority: number
  readonly mode: HostTransportMode
  supports(device: HostTransportTarget): boolean
  request(device: HostTransportTarget, req: HostRpcRequest): Promise<HostRpcResponse>
  dispose(deviceId?: string): void
}

/**
 * Thrown strictly for transport-level failures (ICE failure, DataChannel
 * open timeout, disconnect, signaling failure). Domain/application errors
 * returned by the peer (e.g. `409 session_busy`, `400`, `403`, `404`) MUST
 * be returned as `HostRpcResponse` and NEVER wrapped in this error.
 */
export class HostTransportUnavailableError extends Error {
  public readonly transportId: string
  public readonly cause?: unknown

  constructor(transportId: string, message: string, cause?: unknown) {
    super(message)
    this.name = 'HostTransportUnavailableError'
    this.transportId = transportId
    this.cause = cause
  }
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToBytes(encoded: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(encoded, 'base64'))
  }
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function splitRpcPayloadIntoFrames(
  id: string,
  serializedJson: string,
  chunkSizeBytes = HOST_WEBRTC_WIRE.CHUNK_SIZE_BYTES,
): string[] {
  const bytes = textEncoder.encode(serializedJson)
  if (bytes.length <= chunkSizeBytes) {
    return [serializedJson]
  }
  const total = Math.ceil(bytes.length / chunkSizeBytes)
  const frames: string[] = []
  for (let index = 0; index < total; index += 1) {
    const start = index * chunkSizeBytes
    const end = Math.min(bytes.length, start + chunkSizeBytes)
    const slice = bytes.subarray(start, end)
    frames.push(JSON.stringify(HOST_WEBRTC_WIRE.encodeChunkFrame(id, index, total, bytesToBase64(slice))))
  }
  return frames
}

export class HostRpcChunkReassembler {
  private readonly buffers = new Map<string, { total: number; parts: Map<number, Uint8Array>; updatedAt: number }>()
  private readonly ttlMs: number

  constructor(ttlMs = HOST_WEBRTC_WIRE.PARTIAL_REASSEMBLY_TTL_MS) {
    this.ttlMs = ttlMs
  }

  push(chunk: { id: string; index: number; total: number; data: string }, now = Date.now()): string | null {
    this.prune(now)
    let entry = this.buffers.get(chunk.id)
    if (!entry || entry.total !== chunk.total) {
      entry = { total: chunk.total, parts: new Map(), updatedAt: now }
      this.buffers.set(chunk.id, entry)
    }
    entry.updatedAt = now
    entry.parts.set(chunk.index, base64ToBytes(chunk.data))
    if (entry.parts.size < entry.total) return null

    const ordered: Uint8Array[] = []
    for (let i = 0; i < entry.total; i += 1) {
      const part = entry.parts.get(i)
      if (!part) return null
      ordered.push(part)
    }
    this.buffers.delete(chunk.id)
    return textDecoder.decode(concatBytes(ordered))
  }

  clear(): void {
    this.buffers.clear()
  }

  private prune(now: number): void {
    for (const [id, entry] of this.buffers.entries()) {
      if (now - entry.updatedAt > this.ttlMs) {
        this.buffers.delete(id)
      }
    }
  }
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError')
  }
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function normalizeGatewayOrigin(gatewayOrigin: string): string {
  return gatewayOrigin.trim().replace(/\/+$/u, '')
}

function buildRequestUrl(gatewayOrigin: string, path: string, query?: Record<string, string | undefined>): string {
  const url = new URL(`${normalizeGatewayOrigin(gatewayOrigin)}${path.startsWith('/') ? path : `/${path}`}`)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value.length > 0) {
        url.searchParams.set(key, value)
      }
    }
  }
  return url.toString()
}

async function readJsonPayload(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = () => {
      cleanup()
      reject(createAbortError())
    }
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

let rpcSequence = 0
function nextRpcId(): string {
  rpcSequence += 1
  return `rpc-${Date.now()}-${rpcSequence}`
}

export interface WebRtcPeerConnectionLike {
  connectionState?: string
  iceConnectionState?: string
  onicecandidate: ((event: { candidate: RTCIceCandidateInit | null }) => void) | null
  onconnectionstatechange?: (() => void) | null
  oniceconnectionstatechange?: (() => void) | null
  createDataChannel(label: string, options?: RTCDataChannelInit): WebRtcDataChannelLike
  createOffer(): Promise<RTCSessionDescriptionInit>
  setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void>
  setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void>
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>
  close(): void
}

export interface WebRtcDataChannelLike {
  readyState: string
  onopen: (() => void) | null
  onclose: (() => void) | null
  onerror: ((event?: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  send(data: string): void
  close(): void
}

export interface WebRtcDirectTransportOptions {
  openTimeoutMs?: number
  idleTtlMs?: number
  chunkSizeBytes?: number
  pollIntervalMs?: number
  requestTimeoutMs?: number
  createPeerConnection?: (config?: RTCConfiguration) => WebRtcPeerConnectionLike
}

interface PendingRpc {
  resolve: (response: HostRpcResponse) => void
  reject: (error: unknown) => void
  cleanup: () => void
}

interface CachedPeerSession {
  deviceId: string
  pc: WebRtcPeerConnectionLike
  dc: WebRtcDataChannelLike
  readyPromise: Promise<void>
  pending: Map<string, PendingRpc>
  reassembler: HostRpcChunkReassembler
  idleTimer: ReturnType<typeof setTimeout> | null
  closed: boolean
  destroy: (reason: Error) => void
  touch: () => void
}

function defaultCreatePeerConnection(config?: RTCConfiguration): WebRtcPeerConnectionLike | null {
  if (typeof globalThis.RTCPeerConnection !== 'function') return null
  return new globalThis.RTCPeerConnection(config) as unknown as WebRtcPeerConnectionLike
}

export class WebRtcDirectTransport implements HostClientTransport {
  public readonly id = 'webrtc-direct'
  public readonly priority = 10
  public readonly mode: HostTransportMode = 'webrtc'

  private readonly openTimeoutMs: number
  private readonly idleTtlMs: number
  private readonly chunkSizeBytes: number
  private readonly pollIntervalMs: number
  private readonly requestTimeoutMs: number
  private readonly createPeerConnection: (config?: RTCConfiguration) => WebRtcPeerConnectionLike | null
  private readonly sessions = new Map<string, CachedPeerSession>()

  constructor(options: WebRtcDirectTransportOptions = {}) {
    this.openTimeoutMs = options.openTimeoutMs ?? HOST_WEBRTC_WIRE.OPEN_TIMEOUT_MS
    this.idleTtlMs = options.idleTtlMs ?? HOST_WEBRTC_WIRE.IDLE_TTL_MS
    this.chunkSizeBytes = options.chunkSizeBytes ?? HOST_WEBRTC_WIRE.CHUNK_SIZE_BYTES
    this.pollIntervalMs = options.pollIntervalMs ?? HOST_WEBRTC_WIRE.SIGNAL_POLL_INTERVAL_MS
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000
    this.createPeerConnection = options.createPeerConnection ?? defaultCreatePeerConnection
  }

  supports(device: HostTransportTarget): boolean {
    if (device.webrtcSupported !== true) return false
    if (!device.deviceId?.trim()) return false
    if (this.createPeerConnection === defaultCreatePeerConnection) {
      return typeof globalThis.RTCPeerConnection === 'function'
    }
    return true
  }

  async request(device: HostTransportTarget, req: HostRpcRequest): Promise<HostRpcResponse> {
    if (req.signal?.aborted) throw createAbortError()
    if (!this.supports(device)) {
      throw new HostTransportUnavailableError(this.id, 'WebRTC direct transport is unavailable for this device.')
    }

    const peer = this.getOrCreateSession(device, req.signal)
    peer.touch()

    try {
      await peer.readyPromise
    } catch (error) {
      if (isAbortError(error) || req.signal?.aborted) throw createAbortError()
      throw error instanceof HostTransportUnavailableError
        ? error
        : new HostTransportUnavailableError(this.id, 'WebRTC DataChannel failed to open.', error)
    }

    if (req.signal?.aborted) throw createAbortError()
    if (peer.closed || peer.dc.readyState !== 'open') {
      peer.destroy(new HostTransportUnavailableError(this.id, 'WebRTC DataChannel is not open.'))
      throw new HostTransportUnavailableError(this.id, 'WebRTC DataChannel is not open.')
    }

    const id = req.id?.trim() || nextRpcId()
    const serialized = JSON.stringify(HOST_WEBRTC_WIRE.encodeRpcRequest(id, req))
    const frames = splitRpcPayloadIntoFrames(id, serialized, this.chunkSizeBytes)

    return new Promise<HostRpcResponse>((resolve, reject) => {
      const timeoutTimer = setTimeout(() => {
        const entry = peer.pending.get(id)
        if (!entry) return
        peer.pending.delete(id)
        entry.cleanup()
        const err = new HostTransportUnavailableError(this.id, 'WebRTC RPC response timed out.')
        peer.destroy(err)
        reject(err)
      }, this.requestTimeoutMs)

      const onAbort = () => {
        const entry = peer.pending.get(id)
        if (!entry) return
        peer.pending.delete(id)
        entry.cleanup()
        reject(createAbortError())
      }

      const cleanup = () => {
        clearTimeout(timeoutTimer)
        req.signal?.removeEventListener('abort', onAbort)
      }

      peer.pending.set(id, {
        resolve: (response) => {
          peer.touch()
          cleanup()
          resolve(response)
        },
        reject: (err) => {
          cleanup()
          reject(err)
        },
        cleanup,
      })

      req.signal?.addEventListener('abort', onAbort, { once: true })

      try {
        for (const frame of frames) {
          peer.dc.send(frame)
        }
      } catch (sendError) {
        const entry = peer.pending.get(id)
        if (entry) {
          peer.pending.delete(id)
          entry.cleanup()
        }
        const err = new HostTransportUnavailableError(this.id, 'WebRTC DataChannel send failed.', sendError)
        peer.destroy(err)
        reject(err)
      }
    })
  }

  dispose(deviceId?: string): void {
    const err = new HostTransportUnavailableError(this.id, 'WebRTC transport disposed.')
    if (deviceId) {
      const normalized = deviceId.trim()
      this.sessions.get(normalized)?.destroy(err)
      return
    }
    for (const session of [...this.sessions.values()]) {
      session.destroy(err)
    }
    this.sessions.clear()
  }

  private getOrCreateSession(device: HostTransportTarget, callerSignal?: AbortSignal): CachedPeerSession {
    const deviceId = device.deviceId.trim()
    const existing = this.sessions.get(deviceId)
    if (existing && !existing.closed && existing.dc.readyState !== 'closed') {
      return existing
    }

    const pc = this.createPeerConnection(
      device.iceServers ? { iceServers: device.iceServers } : undefined,
    )
    if (!pc) {
      throw new HostTransportUnavailableError(this.id, 'RTCPeerConnection is not supported in this browser.')
    }

    const dc = pc.createDataChannel(HOST_WEBRTC_WIRE.DATA_CHANNEL_LABEL, { ordered: true })
    const connectController = new AbortController()
    const pending = new Map<string, PendingRpc>()
    const reassembler = new HostRpcChunkReassembler()

    const session: CachedPeerSession = {
      deviceId,
      pc,
      dc,
      readyPromise: Promise.resolve(),
      pending,
      reassembler,
      idleTimer: null,
      closed: false,
      touch: () => {
        if (session.closed) return
        if (session.idleTimer) clearTimeout(session.idleTimer)
        session.idleTimer = setTimeout(() => {
          session.destroy(new HostTransportUnavailableError(this.id, 'WebRTC idle connection closed.'))
        }, this.idleTtlMs)
      },
      destroy: (reason: Error) => {
        if (session.closed) return
        session.closed = true
        if (session.idleTimer) {
          clearTimeout(session.idleTimer)
          session.idleTimer = null
        }
        connectController.abort()
        if (this.sessions.get(deviceId) === session) {
          this.sessions.delete(deviceId)
        }
        reassembler.clear()
        for (const entry of [...pending.values()]) {
          entry.reject(reason)
        }
        pending.clear()
        try { dc.close() } catch { /* ignore */ }
        try { pc.close() } catch { /* ignore */ }
      },
    }

    this.sessions.set(deviceId, session)

    const handleInboundJson = (rawText: string) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch {
        return
      }
      const frame = HOST_WEBRTC_WIRE.decodeRpcFrame(parsed)
      if (frame.kind === 'chunk') {
        const assembled = reassembler.push(frame)
        if (assembled !== null) {
          handleInboundJson(assembled)
        }
        return
      }
      if (frame.kind === 'response') {
        const entry = pending.get(frame.id)
        if (!entry) return
        pending.delete(frame.id)
        entry.resolve(frame.response)
      }
    }

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        handleInboundJson(event.data)
      }
    }

    session.readyPromise = this.connectSession(session, device, connectController.signal, callerSignal)
    session.readyPromise.catch(() => {
      // Handled by caller; ensure teardown happens on failure.
    })
    session.touch()
    return session
  }

  private async connectSession(
    session: CachedPeerSession,
    device: HostTransportTarget,
    connectSignal: AbortSignal,
    callerSignal?: AbortSignal,
  ): Promise<void> {
    const { pc, dc } = session
    const localCandidatesBuffer: RTCIceCandidateInit[] = []
    let signalId: string | null = null
    const seenRemoteCandidates = new Set<string>()

    const postCandidate = (targetSignalId: string, candidate: RTCIceCandidateInit) => {
      const url = buildRequestUrl(device.gatewayOrigin, HOST_WEBRTC_WIRE.signalCandidatesPath(targetSignalId))
      void device.session.fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Xpod-Pod-Url': device.podBaseUrl,
        },
        body: JSON.stringify(HOST_WEBRTC_WIRE.serializeCandidate(candidate)),
        signal: connectSignal,
      }).catch(() => undefined)
    }

    pc.onicecandidate = (event) => {
      if (!event.candidate) return
      if (signalId) {
        postCandidate(signalId, event.candidate)
      } else {
        localCandidatesBuffer.push(event.candidate)
      }
    }

    let rejectOpen: ((error: unknown) => void) | null = null
    const openPromise = new Promise<void>((resolve, reject) => {
      rejectOpen = reject
      if (dc.readyState === 'open') {
        resolve()
        return
      }
      dc.onopen = () => resolve()
      dc.onclose = () => {
        const err = new HostTransportUnavailableError(this.id, 'WebRTC DataChannel closed.')
        session.destroy(err)
        reject(err)
      }
      dc.onerror = (event) => {
        const err = new HostTransportUnavailableError(this.id, 'WebRTC DataChannel error.', event)
        session.destroy(err)
        reject(err)
      }
      const handleStateChange = () => {
        const state = pc.iceConnectionState || pc.connectionState
        if (state === 'failed' || state === 'disconnected' || state === 'closed') {
          const err = new HostTransportUnavailableError(this.id, `WebRTC ICE state became ${state}.`)
          session.destroy(err)
          reject(err)
        }
      }
      pc.oniceconnectionstatechange = handleStateChange
      pc.onconnectionstatechange = handleStateChange
    })

    const timeoutTimer = setTimeout(() => {
      const err = new HostTransportUnavailableError(this.id, `WebRTC direct connect timed out after ${this.openTimeoutMs}ms.`)
      session.destroy(err)
      rejectOpen?.(err)
    }, this.openTimeoutMs)

    const onCallerAbort = () => {
      const err = createAbortError()
      session.destroy(err)
      rejectOpen?.(err)
    }
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

    try {
      const offer = await pc.createOffer()
      if (session.closed || connectSignal.aborted) {
        throw new HostTransportUnavailableError(this.id, 'WebRTC negotiation cancelled.')
      }
      await pc.setLocalDescription(offer)

      const createUrl = buildRequestUrl(device.gatewayOrigin, HOST_WEBRTC_WIRE.SIGNAL_CREATE_PATH)
      const createResponse = await device.session.fetch(createUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Xpod-Pod-Url': device.podBaseUrl,
        },
        body: JSON.stringify(HOST_WEBRTC_WIRE.encodeSignalCreateBody(device.deviceId, offer)),
        signal: connectSignal,
      })
      if (!createResponse.ok) {
        throw new HostTransportUnavailableError(
          this.id,
          `WebRTC signaling create failed (HTTP ${createResponse.status}).`,
        )
      }
      const createPayload = await readJsonPayload(createResponse)
      const parsedCreate = HOST_WEBRTC_WIRE.parseSignalCreateResponse(createPayload)
      if (!parsedCreate.signalId) {
        throw new HostTransportUnavailableError(this.id, 'WebRTC signaling response missing signalId.')
      }
      signalId = parsedCreate.signalId

      while (localCandidatesBuffer.length > 0) {
        const candidate = localCandidatesBuffer.shift()!
        postCandidate(signalId, candidate)
      }

      let remoteSet = false
      const pollLoop = (async () => {
        while (!session.closed && !connectSignal.aborted && dc.readyState !== 'open') {
          const pollUrl = buildRequestUrl(device.gatewayOrigin, HOST_WEBRTC_WIRE.signalDetailPath(signalId))
          const pollResponse = await device.session.fetch(pollUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'X-Xpod-Pod-Url': device.podBaseUrl,
            },
            signal: connectSignal,
          })
          if (!pollResponse.ok) {
            throw new HostTransportUnavailableError(
              this.id,
              `WebRTC signaling poll failed (HTTP ${pollResponse.status}).`,
            )
          }
          const pollPayload = await readJsonPayload(pollResponse)
          const parsedPoll = HOST_WEBRTC_WIRE.parseSignalPollResponse(pollPayload)
          if (parsedPoll.status === 'failed' || parsedPoll.status === 'closed' || parsedPoll.status === 'expired') {
            throw new HostTransportUnavailableError(this.id, `WebRTC signaling ended with status ${parsedPoll.status}.`)
          }
          if (!remoteSet && parsedPoll.answer) {
            await pc.setRemoteDescription(parsedPoll.answer)
            remoteSet = true
          }
          if (remoteSet && parsedPoll.candidates.length > 0) {
            for (const candidate of parsedPoll.candidates) {
              const key = candidate.candidate ?? ''
              if (!key || seenRemoteCandidates.has(key)) continue
              seenRemoteCandidates.add(key)
              await pc.addIceCandidate(candidate).catch(() => undefined)
            }
          }
          if (dc.readyState === 'open' || session.closed || connectSignal.aborted) break
          await sleepWithAbort(this.pollIntervalMs, connectSignal)
        }
      })()

      pollLoop.catch((pollError) => {
        if (dc.readyState !== 'open') {
          rejectOpen?.(pollError)
        }
      })
      await openPromise

      // Replace open-time listeners with runtime tear-down listeners.
      dc.onclose = () => session.destroy(new HostTransportUnavailableError(this.id, 'WebRTC DataChannel closed.'))
      dc.onerror = (event) => session.destroy(new HostTransportUnavailableError(this.id, 'WebRTC DataChannel error.', event))
    } catch (error) {
      if (isAbortError(error) || callerSignal?.aborted) {
        session.destroy(createAbortError())
        throw createAbortError()
      }
      const err = error instanceof HostTransportUnavailableError
        ? error
        : new HostTransportUnavailableError(this.id, 'WebRTC direct connection failed.', error)
      session.destroy(err)
      throw err
    } finally {
      clearTimeout(timeoutTimer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    }
  }
}

export class CloudRelayHttpTransport implements HostClientTransport {
  public readonly id = 'cloud-relay-http'
  public readonly priority = 90
  public readonly mode: HostTransportMode = 'relay'

  supports(): boolean {
    return true
  }

  async request(device: HostTransportTarget, req: HostRpcRequest): Promise<HostRpcResponse> {
    const url = buildRequestUrl(device.gatewayOrigin, req.path, req.query)
    const hasBody = req.body !== undefined && req.method === 'POST'
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Xpod-Pod-Url': device.podBaseUrl,
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(req.headers ?? {}),
    }
    const response = await device.session.fetch(url, {
      method: req.method,
      headers,
      ...(hasBody ? { body: JSON.stringify(req.body) } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
    })
    const body = await readJsonPayload(response)
    return {
      status: response.status,
      ok: response.ok,
      body,
    }
  }

  dispose(): void {
    // Stateless HTTP relay.
  }
}

export class HostClientTransportRouter {
  private readonly transports: HostClientTransport[]
  private readonly activeModeByDevice = new Map<string, HostTransportMode>()
  private readonly listeners = new Set<() => void>()

  constructor(transports?: readonly HostClientTransport[]) {
    const list = transports ? [...transports] : [
      new WebRtcDirectTransport(),
      new CloudRelayHttpTransport(),
    ]
    this.transports = list.sort((left, right) => left.priority - right.priority)
  }

  getActiveMode(deviceId: string | null | undefined): HostTransportMode | null {
    const key = deviceId?.trim()
    if (!key) return null
    return this.activeModeByDevice.get(key) ?? null
  }

  getSnapshot(): ReadonlyMap<string, HostTransportMode> {
    return new Map(this.activeModeByDevice)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setActiveMode(deviceId: string, mode: HostTransportMode): void {
    const key = deviceId.trim()
    if (!key) return
    if (this.activeModeByDevice.get(key) === mode) return
    this.activeModeByDevice.set(key, mode)
    for (const listener of this.listeners) {
      listener()
    }
  }

  async request(device: HostTransportTarget, req: HostRpcRequest): Promise<{
    response: HostRpcResponse
    mode: HostTransportMode
    transportId: string
  }> {
    let lastTransportError: unknown = null
    for (const transport of this.transports) {
      if (!transport.supports(device)) continue
      try {
        const response = await transport.request(device, req)
        this.setActiveMode(device.deviceId, transport.mode)
        return { response, mode: transport.mode, transportId: transport.id }
      } catch (error) {
        if (isAbortError(error) || req.signal?.aborted) {
          throw error
        }
        if (error instanceof HostTransportUnavailableError) {
          lastTransportError = error
          continue
        }
        throw error
      }
    }
    throw lastTransportError ?? new HostTransportUnavailableError('router', 'No available transport for host session.')
  }

  dispose(deviceId?: string): void {
    for (const transport of this.transports) {
      transport.dispose(deviceId)
    }
    if (deviceId) {
      const key = deviceId.trim()
      if (this.activeModeByDevice.delete(key)) {
        for (const listener of this.listeners) listener()
      }
      return
    }
    if (this.activeModeByDevice.size > 0) {
      this.activeModeByDevice.clear()
      for (const listener of this.listeners) listener()
    }
  }
}

export const defaultHostSessionTransportRouter = new HostClientTransportRouter()
