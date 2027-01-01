import { describe, expect, it } from 'vitest'
import {
  formatExecutionDeviceSummary,
  isResetExecutionDeviceQuery,
  matchExecutionDevice,
  readThreadAssistantHarness,
  readThreadExecutionDevice,
  writeThreadAssistantHarnessMetadata,
  writeThreadExecutionDeviceMetadata,
} from './execution-device'

const WORKERS = [
  {
    deviceId: 'worker-mac-mini',
    deviceLabel: 'GBB’s Mac mini',
    workspace: 'https://pod.example/workspaces/sonnet-linx-1/',
    runner: 'acp:claude',
  },
  {
    deviceId: 'worker-mac-mini',
    deviceLabel: 'GBB’s Mac mini',
    workspace: 'https://pod.example/workspaces/sonnet-xpod-1/',
    runner: 'acp:codex',
  },
  {
    deviceId: 'worker-studio',
    deviceLabel: 'Mac Studio',
    workspace: 'https://pod.example/workspaces/main/',
    runner: 'acp:codex',
  },
]

const NODES = [
  {
    deviceId: 'node-laptop',
    label: 'Work MacBook Pro',
    origin: 'https://mbp.example',
    runners: ['acp:agy'],
    online: true,
  },
]

describe('execution-device domain helpers', () => {
  it('round-trips and clears thread.metadata.execution_device safely', () => {
    const device = {
      kind: 'pod-worker' as const,
      deviceId: 'worker-mac-mini',
      label: 'GBB’s Mac mini',
      runner: 'acp:codex',
      updatedAt: '2026-12-30T00:00:00.000Z',
    }
    const meta = writeThreadExecutionDeviceMetadata({ other: 'keep' }, device)
    expect(readThreadExecutionDevice(meta)).toEqual(device)
    expect(readThreadExecutionDevice(JSON.stringify(meta))).toEqual(device)
    expect(formatExecutionDeviceSummary(device)).toContain('GBB’s Mac mini [deviceId=worker-mac-mini]')

    const cleared = writeThreadExecutionDeviceMetadata(meta, null)
    expect(cleared).toEqual({ other: 'keep' })
    expect(readThreadExecutionDevice(cleared)).toBeNull()
  })

  it('recognizes reset queries', () => {
    expect(isResetExecutionDeviceQuery('auto')).toBe(true)
    expect(isResetExecutionDeviceQuery('Default')).toBe(true)
    expect(isResetExecutionDeviceQuery('cloud')).toBe(true)
    expect(isResetExecutionDeviceQuery('clear')).toBe(true)
    expect(isResetExecutionDeviceQuery('默认')).toBe(true)
    expect(isResetExecutionDeviceQuery('mini')).toBe(false)
  })

  it('matches exact ID, exact label, and partial name while deduplicating multiple workspaces on one device', () => {
    const byId = matchExecutionDevice('WORKER-MAC-MINI', { workers: WORKERS, nodes: NODES })
    expect(byId.status).toBe('matched')
    if (byId.status === 'matched' && byId.kind === 'pod-worker') {
      expect(byId.deviceId).toBe('worker-mac-mini')
      expect(byId.workerTargets).toHaveLength(2)
    }

    const byLabel = matchExecutionDevice('mac studio', { workers: WORKERS, nodes: NODES })
    expect(byLabel).toMatchObject({ status: 'matched', kind: 'pod-worker', deviceId: 'worker-studio' })

    // "mini" matches "GBB’s Mac mini" with 2 workspaces and collapses into ONE match!
    const byMini = matchExecutionDevice('mini', { workers: WORKERS, nodes: NODES })
    expect(byMini.status).toBe('matched')
    if (byMini.status === 'matched' && byMini.kind === 'pod-worker') {
      expect(byMini.deviceId).toBe('worker-mac-mini')
      expect(byMini.label).toBe('GBB’s Mac mini')
      expect(byMini.workerTargets).toHaveLength(2)
    }

    const byNode = matchExecutionDevice('macbook', { workers: WORKERS, nodes: NODES })
    expect(byNode).toMatchObject({ status: 'matched', kind: 'paired-node', deviceId: 'node-laptop', origin: 'https://mbp.example' })
  })

  it('reports ambiguity when multiple distinct deviceIds match', () => {
    const ambiguous = matchExecutionDevice('mac', { workers: WORKERS, nodes: NODES })
    expect(ambiguous.status).toBe('ambiguous')
    if (ambiguous.status === 'ambiguous') {
      expect(ambiguous.matches.map((m) => m.deviceId).sort()).toEqual([
        'node-laptop',
        'worker-mac-mini',
        'worker-studio',
      ])
    }
    expect(matchExecutionDevice('nonexistent-box', { workers: WORKERS, nodes: NODES })).toEqual({ status: 'not_found' })
  })

  it('round-trips, clears, and rejects malformed thread.metadata.assistant_harness', () => {
    const harness = {
      harnessId: 'custom-cli',
      harnessName: 'Custom CLI',
      deviceId: 'dev-alpha',
      deviceLabel: 'Workstation A',
      model: 'model-alpha-1',
      modelLabel: 'Alpha One',
      cwd: '/repo/demo',
      sessionKey: 'custom-cli:dev-alpha:sess-1',
      nativeSessionId: 'sess-1',
      updatedAt: '2027-01-01T00:00:00.000Z',
    }
    const meta = writeThreadAssistantHarnessMetadata({ chat_id: '__secretary__', execution_device: { kind: 'pod-worker', deviceId: 'w1', updatedAt: '' } }, {
      ...harness,
      harnessId: '  Custom-CLI ',
      deviceId: ' dev-alpha ',
    })
    expect(readThreadAssistantHarness(meta)).toEqual(harness)
    expect(readThreadAssistantHarness(JSON.stringify(meta))).toEqual(harness)
    expect(meta.chat_id).toBe('__secretary__')

    // Optional fields omitted cleanly when blank.
    const minimal = writeThreadAssistantHarnessMetadata({}, {
      harnessId: 'runner-x',
      deviceId: 'dev-2',
      model: '   ',
      cwd: '',
      sessionKey: undefined,
      updatedAt: '2027-01-01T01:00:00.000Z',
    })
    expect(readThreadAssistantHarness(minimal)).toEqual({
      harnessId: 'runner-x',
      deviceId: 'dev-2',
      updatedAt: '2027-01-01T01:00:00.000Z',
    })

    // Clearing removes assistant_harness while preserving sibling metadata.
    const cleared = writeThreadAssistantHarnessMetadata(meta, null)
    expect(cleared).toEqual({
      chat_id: '__secretary__',
      execution_device: { kind: 'pod-worker', deviceId: 'w1', updatedAt: '' },
    })
    expect(readThreadAssistantHarness(cleared)).toBeNull()

    // Malformed payloads return null.
    expect(readThreadAssistantHarness(null)).toBeNull()
    expect(readThreadAssistantHarness('not-json')).toBeNull()
    expect(readThreadAssistantHarness({ assistant_harness: { harnessId: 'runner-x' } })).toBeNull()
    expect(readThreadAssistantHarness({ assistant_harness: { deviceId: 'dev-1' } })).toBeNull()
    expect(readThreadAssistantHarness({ assistant_harness: 'bad' })).toBeNull()
    expect(readThreadAssistantHarness({ assistant_harness: [] })).toBeNull()
  })
})
