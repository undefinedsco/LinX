/**
 * Orthogonal browser-side transport router for zero-Pod host sessions.
 *
 * Mirrors `undefinedsco/xpod` Track K1 with pluggable transports ordered by
 * ascending priority:
 * - `WebRtcDirectTransport` (priority 10, mode `'webrtc'`): tried ONLY when
 *   the target device advertises `webrtcSupported: true`.
 * - `DirectHttpTransport` (priority 20, mode `'direct'`): tried when the
 *   target device advertises a valid, Mixed-Content-safe `directBaseUrl` (e.g.
 *   `frp` tunnel endpoint).
 * - `CloudRelayHttpTransport` (priority 90, mode `'relay'`): default HTTP
 *   relay wrapper with zero behavior change.
 *
 * All K1 signaling paths, DataChannel label, chunk framing, and JSON field
 * names are isolated in `HOST_WEBRTC_WIRE` so aligning final field names with
 * `xpod` K1 is a single-place diff.
 */

import { EVENTS, type Session } from '@inrupt/solid-client-authn-browser'

export type HostTransportMode = 'webrtc' | 'direct' | 'relay'

export const HOST_TRANSPORT_MODE_LABELS: Readonly<Record<HostTransportMode, string>> = {
  webrtc: '局域网直连',
  direct: '直连隧道',
  relay: '云端中继',
}

export const HOST_DIRECT_HTTP_WIRE = {
  TOKEN_PATH: '/api/host-sessions/direct/token',
  RPC_PATH: '/rpc',
  REQUEST_TIMEOUT_MS: 4_000,
  TOKEN_REFRESH_SKEW_MS: 30_000,
  DEFAULT_TOKEN_TTL_MS: 60_000,
} as const

/**
 * Validates `directBaseUrl` against the Mixed Content guard:
 * - On `https:` pages, `directBaseUrl` MUST use `https:`.
 * - On `http:` pages, `https:` is allowed, and `http:` is allowed ONLY for
 *   `localhost` or `127.0.0.1`.
 * - All other schemes and insecure hosts are rejected.
 */
export function isAllowedDirectBaseUrl(
  rawUrl: string | null | undefined,
  pageProtocol?: string,
): boolean {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.protocol === 'https:') return true
  if (parsed.protocol === 'http:') {
    const effectivePageProtocol = (pageProtocol ?? globalThis.location?.protocol ?? '').toLowerCase()
    if (effectivePageProtocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1'
  }
  return false
}

function decodeTypedRpcResponsePayload(record: Record<string, unknown>): HostRpcResponse | null {
  if (typeof record.ok !== 'boolean') return null
  if (record.ok) {
    return {
      status: 200,
      ok: true,
      body: record.result ?? null,
    }
  }
  const errObj = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
    ? record.error as Record<string, unknown>
    : null
  const code = typeof errObj?.code === 'string' && errObj.code.trim()
    ? errObj.code.trim()
    : 'execution_failed'
  const message = typeof errObj?.message === 'string' ? errObj.message : ''
  const status = HOST_WEBRTC_WIRE.mapRpcErrorStatus(code)
  return {
    status,
    ok: false,
    body: {
      error: { code, ...(message ? { message } : {}) },
      ...(message ? { message } : {}),
    },
  }
}

/**
 * Single centralized wire-shape specification locked to `undefinedsco/xpod#527`
 * (`a52f4ac6245eb474be9ddfe9e63ff9296892ebf8`):
 * - Signaling create: `POST /api/host-sessions/webrtc/sessions` `{ deviceId, offer: { type: "offer", sdp } }`
 *                     -> `201 { signalId, deviceId, status: "pending", expiresAt, jobId }`
 * - Signaling poll:   `GET /api/host-sessions/webrtc/sessions/:signalId`
 *                     -> `{ signalId, deviceId, status: "pending" | "answered" | "expired", offer, answer?, clientCandidates, hostCandidates, createdAt, expiresAt }`
 * - Trickle ICE:      `POST /api/host-sessions/webrtc/sessions/:signalId/candidates` `{ candidate }`
 * - DC RPC request:   `{ type: "rpc_request", id, op: "read_messages" | "continue" | "start", payload }`
 * - DC RPC response:  `{ type: "rpc_response", id, ok: true, result }`
 *                   | `{ type: "rpc_response", id, ok: false, error: { code, message } }`
 * - Chunk frame:      `{ type: "chunk", id, seq, total, data }` (UTF-8-safe JSON slices, 48 KiB = 49,152 bytes)
 */
export const HOST_WEBRTC_WIRE = {
  DATA_CHANNEL_LABEL: 'xpod-host-rpc',
  OPEN_TIMEOUT_MS: 2_500,
  IDLE_TTL_MS: 5 * 60 * 1_000,
  CHUNK_SIZE_BYTES: 49_152,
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
    hostCandidates: RTCIceCandidateInit[]
  } => {
    const rawAnswer = payload?.answer
    const answer = rawAnswer && typeof rawAnswer === 'object' && typeof (rawAnswer as RTCSessionDescriptionInit).sdp === 'string'
      ? {
          type: ((rawAnswer as RTCSessionDescriptionInit).type || 'answer') as RTCSdpType,
          sdp: (rawAnswer as RTCSessionDescriptionInit).sdp,
        }
      : null
    const rawCandidates = Array.isArray(payload?.hostCandidates) ? payload.hostCandidates : []
    const hostCandidates = rawCandidates.filter((item): item is RTCIceCandidateInit => Boolean(
      item && typeof item === 'object' && typeof (item as RTCIceCandidateInit).candidate === 'string',
    ))
    return {
      status: typeof payload?.status === 'string' ? payload.status : '',
      answer,
      hostCandidates,
    }
  },
  serializeCandidate: (candidate: RTCIceCandidateInit) => ({ candidate }),
  encodeRpcRequest: (id: string, op: HostRpcOp, payload: Record<string, unknown>) => ({
    type: 'rpc_request' as const,
    id,
    op,
    payload,
  }),
  mapRpcErrorStatus: (code: string): number => {
    switch (code) {
      case 'session_busy':
        return 409
      case 'invalid_request':
      case 'unsupported_op':
      case 'takeover_unsupported':
      case 'create_unsupported':
        return 400
      case 'session_not_found':
        return 404
      case 'unauthorized':
        return 401
      case 'forbidden':
        return 403
      case 'session_identity_conflict':
        return 422
      case 'device_offline':
        return 503
      case 'expired':
        return 504
      case 'execution_failed':
      default:
        return 500
    }
  },
  decodeRpcFrame: (raw: unknown):
    | { kind: 'chunk'; id: string; seq: number; total: number; data: string }
    | { kind: 'response'; id: string; response: HostRpcResponse }
    | { kind: 'unknown' } => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'unknown' }
    const record = raw as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id) return { kind: 'unknown' }
    if (
      record.type === 'chunk'
      && typeof record.seq === 'number'
      && typeof record.total === 'number'
      && Number.isInteger(record.seq)
      && Number.isInteger(record.total)
      && record.total > 0
      && record.seq >= 0
      && record.seq < record.total
      && typeof record.data === 'string'
    ) {
      return {
        kind: 'chunk',
        id,
        seq: record.seq,
        total: record.total,
        data: record.data,
      }
    }
    if (record.type === 'rpc_response') {
      const response = decodeTypedRpcResponsePayload(record)
      if (response) {
        return { kind: 'response', id, response }
      }
    }
    return { kind: 'unknown' }
  },
  encodeChunkFrame: (id: string, seq: number, total: number, data: string) => ({
    type: 'chunk' as const,
    id,
    seq,
    total,
    data,
  }),
}

export type HostRpcOp = 'read_messages' | 'continue' | 'start'

export interface HostTransportTarget {
  deviceId: string
  webrtcSupported?: boolean
  directBaseUrl?: string
  gatewayOrigin: string
  podBaseUrl: string
  session: Pick<Session, 'fetch'> & Partial<Pick<Session, 'info' | 'events'>>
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
  /** Typed `xpod#527` DataChannel RPC operation; omitted requests stay on HTTP relay. */
  op?: HostRpcOp
  /** Typed `xpod#527` DataChannel RPC payload corresponding to `op`. */
  payload?: Record<string, unknown>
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
  disposeSession?(session: HostTransportTarget['session']): void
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

// A transport peer or bearer token must never cross an authentication or Pod boundary.
const transportSessionIds = new WeakMap<object, number>()
let nextTransportSessionId = 0
function transportCacheKey(device: HostTransportTarget): string {
  let id = transportSessionIds.get(device.session)
  if (!id) {
    id = ++nextTransportSessionId
    transportSessionIds.set(device.session, id)
  }
  return JSON.stringify([device.deviceId.trim(), device.gatewayOrigin, device.podBaseUrl,
    device.directBaseUrl ?? '', device.session.info?.webId ?? '', device.session.info?.sessionId ?? '', id])
}

/** The request may have been accepted; retrying it could duplicate a mutation. */
export class HostTransportUncertainMutationError extends Error {
  constructor(public readonly cause: unknown) {
    super('The host may have accepted the request, but its response was lost.')
    this.name = 'HostTransportUncertainMutationError'
  }
}

const textEncoder = new TextEncoder()

/**
 * Splits a JSON string into UTF-8-safe string slices whose FULL JSON-encoded
 * `{ type: 'chunk', id, seq, total, data }` envelope never exceeds
 * `chunkSizeBytes` UTF-8 bytes (accounting for `JSON.stringify` escaping of
 * quotes, backslashes, newlines, and control characters).
 */
export function splitRpcPayloadIntoFrames(
  id: string,
  serializedJson: string,
  chunkSizeBytes = HOST_WEBRTC_WIRE.CHUNK_SIZE_BYTES,
): string[] {
  const totalBytes = textEncoder.encode(serializedJson).byteLength
  if (totalBytes <= chunkSizeBytes) {
    return [serializedJson]
  }
  const probeEnvelopeBytes = textEncoder.encode(
    JSON.stringify(HOST_WEBRTC_WIRE.encodeChunkFrame(id, 999_999, 999_999, '')),
  ).byteLength
  const maxEscapedDataBytes = Math.max(1, chunkSizeBytes - probeEnvelopeBytes)
  const slices: string[] = []
  let current = ''
  let currentEscapedBytes = 0
  for (const ch of serializedJson) {
    const escapedChBytes = Math.max(1, textEncoder.encode(JSON.stringify(ch)).byteLength - 2)
    if (currentEscapedBytes > 0 && currentEscapedBytes + escapedChBytes > maxEscapedDataBytes) {
      slices.push(current)
      current = ch
      currentEscapedBytes = escapedChBytes
    } else {
      current += ch
      currentEscapedBytes += escapedChBytes
    }
  }
  if (current.length > 0) slices.push(current)
  const total = slices.length
  return slices.map((data, seq) => JSON.stringify(HOST_WEBRTC_WIRE.encodeChunkFrame(id, seq, total, data)))
}

export class HostRpcChunkReassembler {
  private readonly buffers = new Map<string, { total: number; parts: Map<number, string>; updatedAt: number }>()
  private readonly ttlMs: number

  constructor(ttlMs = HOST_WEBRTC_WIRE.PARTIAL_REASSEMBLY_TTL_MS) {
    this.ttlMs = ttlMs
  }

  push(chunk: { id: string; seq: number; total: number; data: string }, now = Date.now()): string | null {
    this.prune(now)
    let entry = this.buffers.get(chunk.id)
    if (!entry || entry.total !== chunk.total) {
      entry = { total: chunk.total, parts: new Map(), updatedAt: now }
      this.buffers.set(chunk.id, entry)
    }
    entry.updatedAt = now
    entry.parts.set(chunk.seq, chunk.data)
    if (entry.parts.size < entry.total) return null

    const ordered: string[] = []
    for (let seq = 0; seq < entry.total; seq += 1) {
      const part = entry.parts.get(seq)
      if (part === undefined) {
        this.buffers.delete(chunk.id)
        throw new Error(`Missing WebRTC chunk sequence ${seq} of ${entry.total}.`)
      }
      ordered.push(part)
    }
    this.buffers.delete(chunk.id)
    return ordered.join('')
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

function awaitReadyWithSignal(readyPromise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return readyPromise
  if (signal.aborted) return Promise.reject(createAbortError())
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(createAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    readyPromise.then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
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
  owner: HostTransportTarget['session']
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

    const peer = this.getOrCreateSession(device)
    peer.touch()

    try {
      await awaitReadyWithSignal(peer.readyPromise, req.signal)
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

    if (!req.op || !req.payload) {
      throw new HostTransportUnavailableError(this.id, 'WebRTC RPC requires typed op and payload.')
    }

    const id = req.id?.trim() || nextRpcId()
    const serialized = JSON.stringify(HOST_WEBRTC_WIRE.encodeRpcRequest(id, req.op, req.payload))
    const frames = splitRpcPayloadIntoFrames(id, serialized, this.chunkSizeBytes)

    let sendAttempted = false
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
          sendAttempted = true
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
    }).catch((error: unknown) => {
      if (req.method === 'POST' && sendAttempted && error instanceof HostTransportUnavailableError) {
        throw new HostTransportUncertainMutationError(error)
      }
      throw error
    })
  }

  dispose(deviceId?: string): void {
    const err = new HostTransportUnavailableError(this.id, 'WebRTC transport disposed.')
    if (deviceId) {
      const normalized = deviceId.trim()
      for (const session of this.sessions.values()) {
        if (session.deviceId === normalized) session.destroy(err)
      }
      return
    }
    for (const session of [...this.sessions.values()]) {
      session.destroy(err)
    }
    this.sessions.clear()
  }

  disposeSession(owner: HostTransportTarget['session']): void {
    const error = new HostTransportUnavailableError(this.id, 'Authentication session ended.')
    for (const peer of this.sessions.values()) {
      if (peer.owner === owner) peer.destroy(error)
    }
  }

  private getOrCreateSession(device: HostTransportTarget): CachedPeerSession {
    const deviceId = device.deviceId.trim()
    const cacheKey = transportCacheKey(device)
    const existing = this.sessions.get(cacheKey)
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
      owner: device.session,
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
        if (this.sessions.get(cacheKey) === session) {
          this.sessions.delete(cacheKey)
        }
        reassembler.clear()
        for (const entry of [...pending.values()]) {
          entry.reject(reason)
        }
        pending.clear()
        try {
          dc.onopen = null
          dc.onclose = null
          dc.onerror = null
          dc.onmessage = null
          dc.close()
        } catch { /* ignore */ }
        try {
          pc.onicecandidate = null
          pc.oniceconnectionstatechange = null
          pc.onconnectionstatechange = null
          pc.close()
        } catch { /* ignore */ }
      },
    }

    this.sessions.set(cacheKey, session)

    const handleInboundJson = (rawText: string, expectedId?: string) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawText)
      } catch (parseError) {
        if (expectedId) {
          const entry = pending.get(expectedId)
          if (entry) {
            pending.delete(expectedId)
            entry.reject(new HostTransportUnavailableError(
              this.id,
              'Failed to parse reassembled WebRTC RPC JSON.',
              parseError,
            ))
          }
        }
        return
      }
      const frame = HOST_WEBRTC_WIRE.decodeRpcFrame(parsed)
      if (frame.kind === 'chunk') {
        let assembled: string | null
        try {
          assembled = reassembler.push(frame)
        } catch (decodeError) {
          const entry = pending.get(frame.id)
          if (entry) {
            pending.delete(frame.id)
            entry.reject(new HostTransportUnavailableError(
              this.id,
              'Failed to reassemble WebRTC chunk payload.',
              decodeError,
            ))
          }
          return
        }
        if (assembled !== null) {
          handleInboundJson(assembled, frame.id)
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

    session.readyPromise = this.connectSession(session, device, connectController)
    session.readyPromise.catch(() => {
      // Handled by caller; ensure teardown happens on failure.
    })
    session.touch()
    return session
  }

  private async connectSession(
    session: CachedPeerSession,
    device: HostTransportTarget,
    connectController: AbortController,
  ): Promise<void> {
    const connectSignal = connectController.signal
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
          if (remoteSet && parsedPoll.hostCandidates.length > 0) {
            for (const candidate of parsedPoll.hostCandidates) {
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
      // Stop any in-flight signaling poll/sleep as soon as the DataChannel opens.
      connectController.abort()

      // Replace open-time listeners with runtime tear-down listeners.
      dc.onclose = () => session.destroy(new HostTransportUnavailableError(this.id, 'WebRTC DataChannel closed.'))
      dc.onerror = (event) => session.destroy(new HostTransportUnavailableError(this.id, 'WebRTC DataChannel error.', event))
    } catch (error) {
      const err = error instanceof HostTransportUnavailableError
        ? error
        : new HostTransportUnavailableError(this.id, 'WebRTC direct connection failed.', error)
      session.destroy(err)
      throw err
    } finally {
      clearTimeout(timeoutTimer)
    }
  }
}

export interface DirectHttpTransportOptions {
  requestTimeoutMs?: number
  tokenRefreshSkewMs?: number
  fetchImpl?: typeof fetch
  now?: () => number
  getPageProtocol?: () => string
}

interface CachedDirectToken {
  targetBaseUrl: string
  directBaseUrl: string
  token: string
  expiresAtMs: number
}

function parseTokenExpiresAtMs(raw: unknown, nowMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1_000_000_000_000 ? raw : raw * 1_000
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return nowMs + HOST_DIRECT_HTTP_WIRE.DEFAULT_TOKEN_TTL_MS
}

function createCombinedAbortSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onCallerAbort = () => {
    controller.abort()
  }
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort()
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    },
  }
}

export class DirectHttpTransport implements HostClientTransport {
  public readonly id = 'direct-http'
  public readonly priority = 20
  public readonly mode: HostTransportMode = 'direct'

  private readonly requestTimeoutMs: number
  private readonly tokenRefreshSkewMs: number
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly getPageProtocol: () => string
  private readonly tokenCache = new Map<string, CachedDirectToken>()
  private readonly sessionEpoch = new WeakMap<object, number>()

  constructor(options: DirectHttpTransportOptions = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? HOST_DIRECT_HTTP_WIRE.REQUEST_TIMEOUT_MS
    this.tokenRefreshSkewMs = options.tokenRefreshSkewMs ?? HOST_DIRECT_HTTP_WIRE.TOKEN_REFRESH_SKEW_MS
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.now = options.now ?? (() => Date.now())
    this.getPageProtocol = options.getPageProtocol ?? (() => globalThis.location?.protocol ?? '')
  }

  supports(device: HostTransportTarget): boolean {
    if (!device.deviceId?.trim()) return false
    return isAllowedDirectBaseUrl(device.directBaseUrl, this.getPageProtocol())
  }

  async request(device: HostTransportTarget, req: HostRpcRequest): Promise<HostRpcResponse> {
    if (req.signal?.aborted) throw createAbortError()
    if (!this.supports(device)) {
      throw new HostTransportUnavailableError(this.id, 'Direct HTTP transport is unavailable for this device.')
    }
    if (!req.op || !req.payload) {
      throw new HostTransportUnavailableError(this.id, 'Direct HTTP RPC requires typed op and payload.')
    }

    const deviceId = device.deviceId.trim()
    const cacheKey = transportCacheKey(device)
    const targetBaseUrl = normalizeGatewayOrigin(device.directBaseUrl!)
    const rpcId = req.id?.trim() || nextRpcId()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const tokenEntry = await this.getOrFetchToken(device, deviceId, cacheKey, targetBaseUrl, req.signal)
      let response: Response
      try {
        response = await this.sendDirectRpc(tokenEntry, rpcId, req.op, req.payload, req.signal)
      } catch (error) {
        if (req.method === 'POST' && error instanceof HostTransportUnavailableError) {
          throw new HostTransportUncertainMutationError(error)
        }
        throw error
      }
      if (response.status === 401 && req.method === 'GET' && attempt === 0) {
        this.tokenCache.delete(cacheKey)
        continue
      }
      const payload = await readJsonPayload(response)
      const decoded = payload && decodeTypedRpcResponsePayload(payload)
      if (decoded) return decoded
      if (!response.ok) {
        return { status: response.status, ok: false, body: payload }
      }
      const error = new HostTransportUnavailableError(this.id, 'Direct HTTP RPC returned an invalid response envelope.')
      if (req.method === 'POST') throw new HostTransportUncertainMutationError(error)
      throw error
    }

    throw new HostTransportUnavailableError(this.id, 'Direct HTTP RPC exhausted retries.')
  }

  dispose(deviceId?: string): void {
    if (deviceId) {
      for (const key of this.tokenCache.keys()) {
        if (JSON.parse(key)[0] === deviceId.trim()) this.tokenCache.delete(key)
      }
      return
    }
    this.tokenCache.clear()
  }

  disposeSession(session: HostTransportTarget['session']): void {
    this.sessionEpoch.set(session, (this.sessionEpoch.get(session) ?? 0) + 1)
    const id = transportSessionIds.get(session)
    for (const key of this.tokenCache.keys()) {
      if (JSON.parse(key)[6] === id) this.tokenCache.delete(key)
    }
  }

  private async getOrFetchToken(
    device: HostTransportTarget,
    deviceId: string,
    cacheKey: string,
    targetBaseUrl: string,
    callerSignal?: AbortSignal,
  ): Promise<CachedDirectToken> {
    const epoch = this.sessionEpoch.get(device.session) ?? 0
    const cached = this.tokenCache.get(cacheKey)
    if (
      cached
      && cached.targetBaseUrl === targetBaseUrl
      && cached.expiresAtMs - this.now() >= this.tokenRefreshSkewMs
    ) {
      return cached
    }

    const tokenUrl = buildRequestUrl(device.gatewayOrigin, HOST_DIRECT_HTTP_WIRE.TOKEN_PATH)
    const combined = createCombinedAbortSignal(callerSignal, this.requestTimeoutMs)
    try {
      const response = await device.session.fetch(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Xpod-Pod-Url': device.podBaseUrl,
        },
        body: JSON.stringify({ deviceId }),
        signal: combined.signal,
      })
      if (!response.ok) {
        throw new HostTransportUnavailableError(
          this.id,
          `Direct HTTP token request failed (HTTP ${response.status}).`,
        )
      }
      const payload = await readJsonPayload(response)
      const token = typeof payload?.token === 'string' && payload.token.trim()
        ? payload.token.trim()
        : null
      if (!token) {
        throw new HostTransportUnavailableError(this.id, 'Direct HTTP token response missing token.')
      }
      const responseBaseUrl = typeof payload?.directBaseUrl === 'string' && payload.directBaseUrl.trim()
        ? normalizeGatewayOrigin(payload.directBaseUrl)
        : targetBaseUrl
      const directBaseUrl = isAllowedDirectBaseUrl(responseBaseUrl, this.getPageProtocol())
        ? responseBaseUrl
        : targetBaseUrl
      const entry: CachedDirectToken = {
        targetBaseUrl,
        directBaseUrl,
        token,
        expiresAtMs: parseTokenExpiresAtMs(payload?.expiresAt, this.now()),
      }
      if ((this.sessionEpoch.get(device.session) ?? 0) !== epoch) throw createAbortError()
      this.tokenCache.set(cacheKey, entry)
      return entry
    } catch (error) {
      if (callerSignal?.aborted || (isAbortError(error) && !combined.didTimeout())) {
        throw createAbortError()
      }
      if (error instanceof HostTransportUnavailableError) throw error
      throw new HostTransportUnavailableError(
        this.id,
        combined.didTimeout() ? 'Direct HTTP token request timed out.' : 'Direct HTTP token request failed.',
        error,
      )
    } finally {
      combined.cleanup()
    }
  }

  private async sendDirectRpc(
    tokenEntry: CachedDirectToken,
    id: string,
    op: HostRpcOp,
    payload: Record<string, unknown>,
    callerSignal?: AbortSignal,
  ): Promise<Response> {
    const rpcUrl = `${tokenEntry.directBaseUrl}${HOST_DIRECT_HTTP_WIRE.RPC_PATH}`
    const combined = createCombinedAbortSignal(callerSignal, this.requestTimeoutMs)
    try {
      return await this.fetchImpl(rpcUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenEntry.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ id, op, payload }),
        signal: combined.signal,
      })
    } catch (error) {
      if (callerSignal?.aborted || (isAbortError(error) && !combined.didTimeout())) {
        throw createAbortError()
      }
      throw new HostTransportUnavailableError(
        this.id,
        combined.didTimeout() ? `Direct HTTP RPC timed out after ${this.requestTimeoutMs}ms.` : 'Direct HTTP RPC network error.',
        error,
      )
    } finally {
      combined.cleanup()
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
  private readonly sessionCleanup = new Map<HostTransportTarget['session'], () => void>()
  private readonly sessionEpoch = new WeakMap<object, number>()
  private readonly modeOwner = new Map<string, HostTransportTarget['session']>()

  constructor(transports?: readonly HostClientTransport[]) {
    const list = transports ? [...transports] : [
      new WebRtcDirectTransport(),
      new DirectHttpTransport(),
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

  private watchSession(session: HostTransportTarget['session']): void {
    if (this.sessionCleanup.has(session)) return
    if (!session.events) {
      this.sessionCleanup.set(session, () => {})
      return
    }
    const end = () => {
      this.sessionEpoch.set(session, (this.sessionEpoch.get(session) ?? 0) + 1)
      for (const transport of this.transports) transport.disposeSession?.(session)
      let changed = false
      for (const [deviceId, owner] of this.modeOwner) {
        if (owner === session) {
          this.modeOwner.delete(deviceId)
          changed = this.activeModeByDevice.delete(deviceId) || changed
        }
      }
      if (changed) for (const listener of this.listeners) listener()
      this.sessionCleanup.get(session)?.()
      this.sessionCleanup.delete(session)
    }
    session.events.on(EVENTS.LOGOUT, end)
    session.events.on(EVENTS.SESSION_EXPIRED, end)
    this.sessionCleanup.set(session, () => {
      session.events?.off(EVENTS.LOGOUT, end)
      session.events?.off(EVENTS.SESSION_EXPIRED, end)
    })
  }

  async request(device: HostTransportTarget, req: HostRpcRequest): Promise<{
    response: HostRpcResponse
    mode: HostTransportMode
    transportId: string
  }> {
    this.watchSession(device.session)
    const epoch = this.sessionEpoch.get(device.session) ?? 0
    let lastTransportError: unknown = null
    for (const transport of this.transports) {
      if (!transport.supports(device)) continue
      try {
        const response = await transport.request(device, req)
        if ((this.sessionEpoch.get(device.session) ?? 0) !== epoch) throw createAbortError()
        this.modeOwner.set(device.deviceId.trim(), device.session)
        this.setActiveMode(device.deviceId, transport.mode)
        return { response, mode: transport.mode, transportId: transport.id }
      } catch (error) {
        if ((this.sessionEpoch.get(device.session) ?? 0) !== epoch) throw createAbortError()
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
    if (!deviceId) {
      for (const session of this.sessionCleanup.keys()) {
        this.sessionEpoch.set(session, (this.sessionEpoch.get(session) ?? 0) + 1)
        for (const transport of this.transports) transport.disposeSession?.(session)
      }
    }
    for (const transport of this.transports) {
      transport.dispose(deviceId)
    }
    if (deviceId) {
      const key = deviceId.trim()
      this.modeOwner.delete(key)
      if (this.activeModeByDevice.delete(key)) {
        for (const listener of this.listeners) listener()
      }
      return
    }
    for (const cleanup of this.sessionCleanup.values()) cleanup()
    this.sessionCleanup.clear()
    this.modeOwner.clear()
    if (this.activeModeByDevice.size > 0) {
      this.activeModeByDevice.clear()
      for (const listener of this.listeners) listener()
    }
  }
}

export const defaultHostSessionTransportRouter = new HostClientTransportRouter()
