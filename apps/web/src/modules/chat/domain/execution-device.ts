/**
 * Pure domain helpers for per-thread execution device selection and readable
 * worker/paired-node matching.
 *
 * Keeps zero React/store/upper-layer imports to obey chat module architecture.
 */

export interface ThreadExecutionDevice {
  kind: 'pod-worker' | 'paired-node'
  deviceId: string
  label?: string
  origin?: string
  workspace?: string
  runner?: string
  updatedAt: string
}

export interface ThreadAssistantHarness {
  harnessId: string
  harnessName?: string
  deviceId: string
  deviceLabel?: string
  model?: string
  modelLabel?: string
  cwd?: string
  sessionKey?: string
  nativeSessionId?: string
  updatedAt: string
}

export interface ExecutionDeviceWorkerCandidate {
  deviceId: string
  deviceLabel?: string
  workspace: string
  runner?: string
  model?: string
  announcedAt?: string
  lastAnsweredAt?: string
}

export interface ExecutionDeviceNodeCandidate {
  deviceId: string
  label: string
  origin?: string
  workspace?: string
  runners: string[]
  online: boolean
  isCloud?: boolean
}

export interface ExecutionDeviceMatchItem {
  kind: 'pod-worker' | 'paired-node'
  deviceId: string
  label?: string
  origin?: string
}

export type ExecutionDeviceMatchResult<
  TWorker extends ExecutionDeviceWorkerCandidate = ExecutionDeviceWorkerCandidate,
  TNode extends ExecutionDeviceNodeCandidate = ExecutionDeviceNodeCandidate,
> =
  | {
      status: 'matched'
      kind: 'pod-worker'
      deviceId: string
      label?: string
      workerTargets: TWorker[]
    }
  | {
      status: 'matched'
      kind: 'paired-node'
      deviceId: string
      label?: string
      origin?: string
      node: TNode
    }
  | {
      status: 'ambiguous'
      matches: ExecutionDeviceMatchItem[]
    }
  | {
      status: 'not_found'
    }

const RESET_DEVICE_QUERIES = new Set([
  'auto',
  'default',
  'cloud',
  'clear',
  'reset',
  'none',
  '自动',
  '默认',
  '自动（默认）',
  '清除',
  '取消',
  '恢复默认',
])

function parseMetadataRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function isResetExecutionDeviceQuery(query: string): boolean {
  return RESET_DEVICE_QUERIES.has(query.trim().toLowerCase())
}

export function readThreadExecutionDevice(metadata: unknown): ThreadExecutionDevice | null {
  const root = parseMetadataRecord(metadata)
  if (!root) return null
  const raw = parseMetadataRecord(root.execution_device)
  if (!raw) return null
  const deviceId = readOptionalString(raw.deviceId)
  const kind = raw.kind === 'pod-worker' || raw.kind === 'paired-node' ? raw.kind : null
  if (!deviceId || !kind) return null
  const label = readOptionalString(raw.label)
  const origin = readOptionalString(raw.origin)
  const workspace = readOptionalString(raw.workspace)
  const runner = readOptionalString(raw.runner)
  const updatedAt = readOptionalString(raw.updatedAt) ?? ''
  return {
    kind,
    deviceId,
    ...(label ? { label } : {}),
    ...(origin ? { origin } : {}),
    ...(workspace ? { workspace } : {}),
    ...(runner ? { runner } : {}),
    updatedAt,
  }
}

export function writeThreadExecutionDeviceMetadata(
  metadata: unknown,
  device: ThreadExecutionDevice | null,
): Record<string, unknown> {
  const base = parseMetadataRecord(metadata) ?? {}
  const next: Record<string, unknown> = { ...base }
  if (device) {
    next.execution_device = {
      kind: device.kind,
      deviceId: device.deviceId,
      ...(device.label ? { label: device.label } : {}),
      ...(device.origin ? { origin: device.origin } : {}),
      ...(device.workspace ? { workspace: device.workspace } : {}),
      ...(device.runner ? { runner: device.runner } : {}),
      updatedAt: device.updatedAt,
    }
  } else {
    delete next.execution_device
  }
  return next
}

export function readThreadAssistantHarness(metadata: unknown): ThreadAssistantHarness | null {
  const root = parseMetadataRecord(metadata)
  if (!root) return null
  const raw = parseMetadataRecord(root.assistant_harness)
  if (!raw) return null
  const harnessId = readOptionalString(raw.harnessId)?.toLowerCase()
  const deviceId = readOptionalString(raw.deviceId)
  if (!harnessId || !deviceId) return null
  const harnessName = readOptionalString(raw.harnessName)
  const deviceLabel = readOptionalString(raw.deviceLabel)
  const model = readOptionalString(raw.model)
  const modelLabel = readOptionalString(raw.modelLabel)
  const cwd = readOptionalString(raw.cwd)
  const sessionKey = readOptionalString(raw.sessionKey)
  const nativeSessionId = readOptionalString(raw.nativeSessionId)
  const updatedAt = readOptionalString(raw.updatedAt) ?? ''
  return {
    harnessId,
    ...(harnessName ? { harnessName } : {}),
    deviceId,
    ...(deviceLabel ? { deviceLabel } : {}),
    ...(model ? { model } : {}),
    ...(modelLabel ? { modelLabel } : {}),
    ...(cwd ? { cwd } : {}),
    ...(sessionKey ? { sessionKey } : {}),
    ...(nativeSessionId ? { nativeSessionId } : {}),
    updatedAt,
  }
}

export function writeThreadAssistantHarnessMetadata(
  metadata: unknown,
  harness: ThreadAssistantHarness | null,
): Record<string, unknown> {
  const base = parseMetadataRecord(metadata) ?? {}
  const next: Record<string, unknown> = { ...base }
  if (harness) {
    const harnessId = harness.harnessId.trim().toLowerCase()
    const deviceId = harness.deviceId.trim()
    const harnessName = readOptionalString(harness.harnessName)
    const deviceLabel = readOptionalString(harness.deviceLabel)
    const model = readOptionalString(harness.model)
    const modelLabel = readOptionalString(harness.modelLabel)
    const cwd = readOptionalString(harness.cwd)
    const sessionKey = readOptionalString(harness.sessionKey)
    const nativeSessionId = readOptionalString(harness.nativeSessionId)
    next.assistant_harness = {
      harnessId,
      ...(harnessName ? { harnessName } : {}),
      deviceId,
      ...(deviceLabel ? { deviceLabel } : {}),
      ...(model ? { model } : {}),
      ...(modelLabel ? { modelLabel } : {}),
      ...(cwd ? { cwd } : {}),
      ...(sessionKey ? { sessionKey } : {}),
      ...(nativeSessionId ? { nativeSessionId } : {}),
      updatedAt: harness.updatedAt,
    }
  } else {
    delete next.assistant_harness
  }
  return next
}

export function formatExecutionDeviceSummary(device: ThreadExecutionDevice): string {
  const display = device.label ? `${device.label} [deviceId=${device.deviceId}]` : device.deviceId
  const extras = [
    device.kind === 'pod-worker' ? 'xpod worker' : '已配对设备',
    device.runner ? `执行器=${device.runner}` : '',
    device.workspace ? `目录=${device.workspace}` : '',
  ].filter(Boolean)
  return `${display}（${extras.join('，')}）`
}

interface DeviceGroup<
  TWorker extends ExecutionDeviceWorkerCandidate,
  TNode extends ExecutionDeviceNodeCandidate,
> {
  kind: 'pod-worker' | 'paired-node'
  deviceId: string
  label?: string
  origin?: string
  workerTargets: TWorker[]
  node?: TNode
}

function buildDeviceGroups<
  TWorker extends ExecutionDeviceWorkerCandidate,
  TNode extends ExecutionDeviceNodeCandidate,
>(
  workers: readonly TWorker[],
  nodes: readonly TNode[],
): Array<DeviceGroup<TWorker, TNode>> {
  const workerMap = new Map<string, DeviceGroup<TWorker, TNode>>()
  for (const target of workers) {
    const existing = workerMap.get(target.deviceId)
    if (existing) {
      existing.workerTargets.push(target)
      if (!existing.label && target.deviceLabel) existing.label = target.deviceLabel
    } else {
      workerMap.set(target.deviceId, {
        kind: 'pod-worker',
        deviceId: target.deviceId,
        ...(target.deviceLabel ? { label: target.deviceLabel } : {}),
        workerTargets: [target],
      })
    }
  }

  const nodeGroups: Array<DeviceGroup<TWorker, TNode>> = []
  const seenNodeIds = new Set<string>()
  for (const node of nodes) {
    if (seenNodeIds.has(node.deviceId)) continue
    seenNodeIds.add(node.deviceId)
    nodeGroups.push({
      kind: 'paired-node',
      deviceId: node.deviceId,
      label: node.label,
      ...(node.origin ? { origin: node.origin } : {}),
      workerTargets: [],
      node,
    })
  }

  return [...workerMap.values(), ...nodeGroups]
}

function toMatchResult<
  TWorker extends ExecutionDeviceWorkerCandidate,
  TNode extends ExecutionDeviceNodeCandidate,
>(groups: ReadonlyArray<DeviceGroup<TWorker, TNode>>): ExecutionDeviceMatchResult<TWorker, TNode> {
  if (groups.length === 0) return { status: 'not_found' }
  // Deduplicate by deviceId: if a single machine appears as both worker & node,
  // prefer the worker group only when there is no ambiguity across distinct machines.
  const distinctDeviceIds = new Set(groups.map((group) => group.deviceId))
  if (distinctDeviceIds.size === 1) {
    const [first] = groups
    if (first.kind === 'pod-worker') {
      return {
        status: 'matched',
        kind: 'pod-worker',
        deviceId: first.deviceId,
        ...(first.label ? { label: first.label } : {}),
        workerTargets: first.workerTargets,
      }
    }
    return {
      status: 'matched',
      kind: 'paired-node',
      deviceId: first.deviceId,
      ...(first.label ? { label: first.label } : {}),
      ...(first.origin ? { origin: first.origin } : {}),
      node: first.node!,
    }
  }
  const seen = new Set<string>()
  const matches: ExecutionDeviceMatchItem[] = []
  for (const group of groups) {
    if (seen.has(group.deviceId)) continue
    seen.add(group.deviceId)
    matches.push({
      kind: group.kind,
      deviceId: group.deviceId,
      ...(group.label ? { label: group.label } : {}),
      ...(group.origin ? { origin: group.origin } : {}),
    })
  }
  return { status: 'ambiguous', matches }
}

/**
 * Matches a user/model device query against Pod workers and paired nodes:
 * 1. Exact `deviceId` (case-insensitive)
 * 2. Exact readable label (case-insensitive)
 * 3. Substring / token match on readable label or `deviceId`
 *
 * Multiple workspaces on the same `deviceId` collapse into ONE match.
 */
export function matchExecutionDevice<
  TWorker extends ExecutionDeviceWorkerCandidate,
  TNode extends ExecutionDeviceNodeCandidate,
>(
  rawQuery: string,
  candidates: {
    workers: readonly TWorker[]
    nodes: readonly TNode[]
  },
): ExecutionDeviceMatchResult<TWorker, TNode> {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return { status: 'not_found' }

  const groups = buildDeviceGroups(candidates.workers, candidates.nodes)
  if (groups.length === 0) return { status: 'not_found' }

  const exactId = groups.filter((group) => group.deviceId.toLowerCase() === query)
  if (exactId.length > 0) return toMatchResult(exactId)

  const exactLabel = groups.filter((group) => (group.label ?? '').trim().toLowerCase() === query)
  if (exactLabel.length > 0) return toMatchResult(exactLabel)

  const tokens = query.split(/[\s\-_]+/u).filter(Boolean)
  const partial = groups.filter((group) => {
    const haystack = `${group.label ?? ''} ${group.deviceId}`.toLowerCase()
    if (haystack.includes(query)) return true
    return tokens.length > 1 && tokens.every((token) => haystack.includes(token))
  })
  if (partial.length > 0) return toMatchResult(partial)

  return { status: 'not_found' }
}
