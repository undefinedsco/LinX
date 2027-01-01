import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostHarnessCapability, HostSessionCatalogEntry } from '../data/host-session-api'

const mockUpdateAgentProfile = vi.fn()
const mockUpdateAgentModel = vi.fn()
const mockUpdateThread = vi.fn()
const mockToast = vi.fn()
const mockHostEntries = { current: [] as HostSessionCatalogEntry[] }
const mockHostHarnesses = { current: [] as HostHarnessCapability[] }
const mockActiveThread = { current: null as Record<string, unknown> | null }
let conditionsRequest = 0

class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', ResizeObserverStub)
Element.prototype.scrollIntoView = vi.fn()

vi.mock('../features/host-sessions/host-harness-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/host-sessions/host-harness-catalog')>()
  return {
    ...actual,
    useHostSessionsCatalog: () => ({
      entries: mockHostEntries.current,
      harnesses: mockHostHarnesses.current,
      isLoading: false,
      isError: false,
      isFetching: false,
      hasResolved: true,
      refetch: vi.fn(),
    }),
  }
})

vi.mock('@/modules/favorites/collections', () => ({
  favoriteHooks: { onStarredChange: vi.fn(async () => undefined) },
  useFavoriteList: () => ({ data: [] }),
}))

vi.mock('@/modules/my-ai/app/open-method', () => ({
  useOpenAgentMethod: () => vi.fn(),
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: { webId: 'https://user.example/profile/card#me' },
      fetch: vi.fn(),
    },
  }),
}))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({
    scopeKey: 'scope-1',
    db: {
      getDialect: () => ({
        getPodUrl: () => 'https://user.example/',
      }),
    },
  }),
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('@/components/ui/model-selector', () => ({
  ModelSelector: ({ value, onChange }: { value?: string; onChange?: (value: string) => void }) => (
    <select aria-label="选择模型" value={value} onChange={(e) => onChange?.(e.target.value)}>
      <option value="undefineds/linx-lite">linx-lite</option>
    </select>
  ),
}))

vi.mock('@/modules/model-services/data/use-model-services', () => ({
  useModelServices: () => ({
    builtinDirectory: { status: 'ready', providers: [] },
    providers: {
      undefineds: {
        id: 'undefineds',
        name: 'LinX Platform',
        enabled: true,
        models: [{ id: 'linx-lite', name: 'LinX Lite', enabled: true, capabilities: [] }],
      },
    },
  }),
}))

vi.mock('@/lib/agent-providers', () => ({
  DEFAULT_LINX_PLATFORM_MODEL_ID: 'linx-lite',
  LINX_PLATFORM_PROVIDER_ID: 'undefineds',
  normalizeChatModelId: (modelId: string) => modelId === 'undefineds/linx-lite' ? 'linx-lite' : modelId,
  findAgentProviderForModel: () => 'undefineds',
  getAgentProviderInfo: () => ({ slug: 'undefineds', displayName: 'LinX Platform', logoUrl: 'undefineds.png' }),
}))

vi.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}))

vi.mock('@/modules/tasks/pod-worker-tasks', () => ({
  PodWorkerTasksClient: class { listTargets = vi.fn().mockResolvedValue([]) },
  isPodWorkerRunning: () => false,
}))

vi.mock('@/modules/tasks/xpod-tasks-client', () => ({
  resolveXpodApiOrigin: () => 'https://api.example',
  XpodTasksClient: class { discoverExecutionNodes = vi.fn().mockResolvedValue({ nodes: [] }) },
}))

vi.mock('../store', () => ({
  useChatStore: (selector: (state: unknown) => unknown) => selector({
    selectedChatId: 'chat/__secretary__',
    selectedThreadId: 'thread-1',
    selectChat: vi.fn(),
    selectThread: vi.fn(),
    executionConditionsRequest: conditionsRequest,
  }),
}))

vi.mock('../app/useChatHistorySync', () => ({
  navigateChatBack: vi.fn(),
  useCompactViewport: () => false,
}))

vi.mock('../collections', () => ({
  LINX_DEFAULT_SECRETARY: {
    agentId: 'agents/__secretary__/',
    contactId: 'contacts/__secretary__',
    chatId: 'chat/__secretary__',
    title: 'AI Secretary',
  },
  isLinxDefaultSecretaryChat: () => true,
  useChatList: () => ({
    data: [{
      id: 'chat/__secretary__',
      title: 'AI Secretary',
      participants: ['https://user.example/profile/card#me', 'contact-iri'],
      metadata: {},
    }],
  }),
  useThreadList: () => ({
    data: mockActiveThread.current ? [mockActiveThread.current] : [],
  }),
  useChatMutations: () => ({
    createThread: { mutateAsync: vi.fn(), isPending: false },
    updateChat: { mutateAsync: vi.fn(), isPending: false },
    updateAgentProfile: { mutateAsync: mockUpdateAgentProfile, isPending: false },
    updateAgentModel: { mutateAsync: mockUpdateAgentModel, isPending: false },
    updateThread: { mutateAsync: mockUpdateThread, isPending: false },
    toggleThreadStar: { mutateAsync: vi.fn(), isPending: false },
  }),
}))

vi.mock('../features/schedule/useThreadSchedule', () => ({
  useThreadSchedule: () => ({ schedule: null, runs: [], setAutoRun: vi.fn(), setRepeat: vi.fn() }),
}))

vi.mock('../contacts-port', () => ({
  agentCollection: { get: () => null },
}))

vi.mock('../utils/chat-participants', () => ({
  getPrimaryParticipantUri: () => 'contact-iri',
}))

vi.mock('@/lib/data/use-entity', () => ({
  useEntity: (_resource: unknown, uri: string | null) => {
    if (uri === 'contact-iri') {
      return {
        data: { id: 'contacts/__secretary__', about: 'agent-iri', '@type': 'Agent' },
        refresh: vi.fn().mockResolvedValue(undefined),
      }
    }
    return {
      data: { id: 'agents/__secretary__/', name: 'LinX 助手', provider: 'undefineds', model: 'linx-lite', metadata: {} },
      refresh: vi.fn().mockResolvedValue(undefined),
    }
  },
}))

vi.mock('@undefineds.co/models', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@undefineds.co/models')>()
  return {
    ...actual,
    isAgentContact: () => true,
    isGroupContact: () => false,
  }
})

import { ChatHeader } from './ChatHeader'

function openModelDialog(rerender: (ui: ReactNode) => void) {
  conditionsRequest += 1
  rerender(<ChatHeader />)
}

describe('ChatHeader assistant harness switcher', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    conditionsRequest = 0
    mockUpdateThread.mockResolvedValue(undefined)
    mockUpdateAgentModel.mockResolvedValue(undefined)
    mockUpdateAgentProfile.mockResolvedValue(undefined)
    mockHostEntries.current = [
      {
        sessionKey: 'runner-a:dev-online:s0',
        harnessId: 'runner-a',
        harnessName: 'Runner A',
        nativeSessionId: 's0',
        title: 'existing',
        deviceId: 'dev-online',
        hostName: 'Studio Online',
        status: 'completed',
        resumable: true,
        updatedAt: '2027-01-01T00:00:00.000Z',
        deviceOnline: true,
      },
      {
        sessionKey: 'runner-a:dev-offline:s1',
        harnessId: 'runner-a',
        harnessName: 'Runner A',
        nativeSessionId: 's1',
        title: 'existing-2',
        deviceId: 'dev-offline',
        hostName: 'Laptop Offline',
        status: 'completed',
        resumable: true,
        updatedAt: '2026-12-30T00:00:00.000Z',
        deviceOnline: false,
      },
    ]
    mockHostHarnesses.current = [
      {
        harnessId: 'runner-a',
        harnessName: 'Runner A',
        supportsCreate: true,
        models: [
          { id: 'alpha-1', name: 'Alpha One' },
          { id: 'alpha-2', name: 'Alpha Two' },
        ],
      },
      {
        harnessId: 'runner-b',
        harnessName: 'Runner B',
        supportsCreate: true,
      },
      {
        harnessId: 'readonly-runner',
        harnessName: 'Readonly Runner',
        supportsCreate: false,
      },
    ]
    mockActiveThread.current = {
      id: 'thread-1',
      metadata: { chat_id: '__secretary__' },
    }
  })

  it('lists only creatable server-declared harnesses, auto-selects first online device, hides Pi controls, and persists assistant_harness', async () => {
    const { rerender } = render(<ChatHeader />)
    openModelDialog(rerender)

    const engineSelect = screen.getByLabelText('驱动引擎') as HTMLSelectElement
    expect([...engineSelect.options].map((o) => o.value)).toEqual(['', 'runner-a', 'runner-b'])
    expect(screen.getByLabelText('选择模型')).toBeTruthy()
    expect(screen.getByLabelText('回答深度')).toBeTruthy()

    fireEvent.change(engineSelect, { target: { value: 'runner-a' } })

    expect(screen.queryByLabelText('选择模型')).toBeNull()
    expect(screen.queryByLabelText('回答深度')).toBeNull()
    expect(screen.getByText(/symphony \/ xpod-cli/)).toBeTruthy()

    const deviceSelect = screen.getByLabelText('执行设备') as HTMLSelectElement
    expect(deviceSelect.value).toBe('dev-online')

    const modelSelect = screen.getByLabelText('模型') as HTMLSelectElement
    fireEvent.change(modelSelect, { target: { value: 'alpha-1' } })

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockUpdateThread).toHaveBeenCalledTimes(1))
    expect(mockUpdateAgentModel).not.toHaveBeenCalled()
    expect(mockUpdateThread.mock.calls[0]?.[0]).toMatchObject({
      id: 'thread-1',
      data: {
        metadata: {
          chat_id: '__secretary__',
          assistant_harness: {
            harnessId: 'runner-a',
            harnessName: 'Runner A',
            deviceId: 'dev-online',
            deviceLabel: 'Studio Online',
            model: 'alpha-1',
            modelLabel: 'Alpha One',
          },
        },
      },
    })
  })

  it('preserves sessionKey on model-only change and clears sessionKey on device or harness change', async () => {
    mockActiveThread.current = {
      id: 'thread-1',
      metadata: {
        chat_id: '__secretary__',
        assistant_harness: {
          harnessId: 'runner-a',
          harnessName: 'Runner A',
          deviceId: 'dev-online',
          deviceLabel: 'Studio Online',
          model: 'alpha-1',
          modelLabel: 'Alpha One',
          sessionKey: 'runner-a:dev-online:live-1',
          nativeSessionId: 'live-1',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      },
    }

    const { rerender } = render(<ChatHeader />)
    openModelDialog(rerender)

    // 1. Model-only change preserves sessionKey & nativeSessionId.
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'alpha-2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockUpdateThread).toHaveBeenCalledTimes(1))
    expect(mockUpdateThread.mock.calls[0]?.[0].data.metadata.assistant_harness).toMatchObject({
      harnessId: 'runner-a',
      deviceId: 'dev-online',
      model: 'alpha-2',
      modelLabel: 'Alpha Two',
      sessionKey: 'runner-a:dev-online:live-1',
      nativeSessionId: 'live-1',
    })

    // 2. Device change clears sessionKey & nativeSessionId.
    openModelDialog(rerender)
    fireEvent.change(screen.getByLabelText('执行设备'), { target: { value: 'dev-offline' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockUpdateThread).toHaveBeenCalledTimes(2))
    const afterDeviceChange = mockUpdateThread.mock.calls[1]?.[0].data.metadata.assistant_harness
    expect(afterDeviceChange.deviceId).toBe('dev-offline')
    expect(afterDeviceChange.sessionKey).toBeUndefined()
    expect(afterDeviceChange.nativeSessionId).toBeUndefined()

    // 3. Switching to a harness without declared models shows text Input fallback & clears sessionKey.
    openModelDialog(rerender)
    fireEvent.change(screen.getByLabelText('驱动引擎'), { target: { value: 'runner-b' } })
    const customModelInput = screen.getByLabelText('模型') as HTMLInputElement
    expect(customModelInput.tagName).toBe('INPUT')
    fireEvent.change(customModelInput, { target: { value: 'custom-m9' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockUpdateThread).toHaveBeenCalledTimes(3))
    const afterHarnessChange = mockUpdateThread.mock.calls[2]?.[0].data.metadata.assistant_harness
    expect(afterHarnessChange.harnessId).toBe('runner-b')
    expect(afterHarnessChange.model).toBe('custom-m9')
    expect(afterHarnessChange.sessionKey).toBeUndefined()
  })

  it('clears assistant_harness when switching back to default Pi', async () => {
    mockActiveThread.current = {
      id: 'thread-1',
      metadata: {
        chat_id: '__secretary__',
        assistant_harness: {
          harnessId: 'runner-a',
          deviceId: 'dev-online',
          sessionKey: 'runner-a:dev-online:live-1',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      },
    }

    const { rerender } = render(<ChatHeader />)
    openModelDialog(rerender)

    fireEvent.change(screen.getByLabelText('驱动引擎'), { target: { value: '' } })
    expect(screen.getByLabelText('选择模型')).toBeTruthy()
    expect(screen.getByLabelText('回答深度')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mockUpdateThread).toHaveBeenCalledTimes(1))
    expect(mockUpdateAgentModel).toHaveBeenCalledTimes(1)
    expect(mockUpdateThread.mock.calls[0]?.[0].data.metadata).toEqual({
      chat_id: '__secretary__',
    })
  })
})
