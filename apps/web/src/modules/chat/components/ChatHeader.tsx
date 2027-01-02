import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { PodWorkerTasksClient, isPodWorkerRunning } from '@/modules/tasks/pod-worker-tasks'
import { resolveXpodApiOrigin, XpodTasksClient } from '@/modules/tasks/xpod-tasks-client'
import {
  readThreadExecutionDevice,
  writeThreadExecutionDeviceMetadata,
  type ThreadExecutionDevice,
} from '../domain/execution-device'
import { Bot, ChevronLeft, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useOpenAgentMethod } from '@/modules/my-ai/app/open-method'
import { ModelSelector } from '@/components/ui/model-selector'
import type { ModelOption } from '@/components/ui/model-selector'
import { useModelServices } from '@/modules/model-services/data/use-model-services'
import type { AIProvider } from '@/modules/model-services/domain/types'
import { useToast } from '@/components/ui/use-toast'
import { useChatStore } from '../store'
import { navigateChatBack, useCompactViewport } from '../app/useChatHistorySync'
import { getPrimaryParticipantUri } from '../utils/chat-participants'
import { useThreadSchedule } from '../features/schedule/useThreadSchedule'
import { describeScheduleRepeat } from '../domain/schedule-label'
import { toStringArray } from '@/lib/utils'
import {
  LINX_DEFAULT_SECRETARY,
  isLinxDefaultSecretaryChat,
  useChatList,
  useChatMutations,
  useThreadList,
} from '../collections'
import { agentCollection } from '../contacts-port'
import { useEntity } from '@/lib/data/use-entity'
import { LINX_ASSISTANT_DEFAULT_AVATAR_URL, avatarTextFor, displayAssistantName } from '../domain/chat-list-model'
import { hasMatrixRoomMetadata, hasMemberRoles } from '../domain/chat-identity'
import {
  buildHostHarnessCatalogChats,
  buildHostHarnessCatalogThreads,
  isCatalogOnlyHostHarnessChat,
  readChatHarnessId,
  useHostSessionsCatalog,
} from '../features/host-sessions/host-harness-catalog'
import { favoriteHooks } from '@/modules/favorites/collections'
import {
  draftHostSessionToThreadRow,
  isDraftHostSessionId,
  promotedHostSessionToThreadRow,
  useDraftHostSessionStore,
} from '../features/host-sessions/draft-host-session'
import {
  patchCachedHostSessionThreadStar,
  resolveCatalogThreadStarred,
  setCatalogStarOverride,
  useCatalogStarState,
  useStarredThreadFavoriteIds,
  writeCachedCatalogStarredId,
} from '../features/host-sessions/direct-chat-threads'
import { parseHostSessionThreadMeta, readHostHarnessRecord } from '../domain/host-session-chat'
import { getHostHarnessControlCapabilities, getHostHarnessStatusBadgeKind } from '../features/conversation/host-harness-conversation'
import { HostSessionStatusBadge, HostSessionSuperAgentControl } from '../features/conversation/HostSessionControlBar'
import type { HostSessionSuperAgentState } from '../data/host-session-api'
import {
  SUPERAGENT_BINDING_POLL_INTERVAL_MS,
  demoteSuperAgentBinding,
  discoverPodRoadmapUrls,
  formatPodRelativeRoadmapPath,
  listSuperAgentBindings,
  promoteSuperAgentBinding,
  validatePodRoadmapUrl,
} from '../data/superagent-binding-store'
import { chatThreadRefsMatch } from '../domain/thread-selection'
import { resolveIsMultiSessionWorkerChat } from '../features/host-sessions/is-multi-session-worker'
import { resolveHostHarnessIconUrl } from '../features/conversation/host-harness-conversation'
import {
  normalizeAIConfigProviderId,
  normalizeAIConfigResourceId,
  contactResource,
  agentResource,
  isAgentContact,
  isGroupContact,
} from '@undefineds.co/models'
import { DEFAULT_LINX_PLATFORM_MODEL_ID, LINX_PLATFORM_PROVIDER_ID, findAgentProviderForModel, getAgentProviderInfo, normalizeChatModelId } from '@/lib/agent-providers'
import { formatLoginErrorForUser } from '@/modules/login/error-messages'
import {
  DEFAULT_AGENT_REASONING_EFFORT,
  describeAgentReasoningEffort,
  describeAgentWorkspaceAccess,
  normalizeAgentReasoningEffort,
  readAgentAiRuntimeLocation,
  readAgentReasoningEffort,
  type AgentAiRuntimeLocation,
  type AgentReasoningEffort,
} from '../agent-runtime-location'

const LINX_DEFAULT_MODEL_NAMES: Record<string, string> = {
  'linx': 'LinX',
  'linx-lite': 'LinX Lite',
  'linx-pro': 'LinX Pro',
}

function formatConfiguredModelName(modelId: string, configuredName?: string): string {
  const normalizedId = modelId.trim()
  const trimmedName = configuredName?.trim()
  if (trimmedName && trimmedName.toLowerCase() !== normalizedId.toLowerCase()) return trimmedName
  return LINX_DEFAULT_MODEL_NAMES[normalizedId] ?? trimmedName ?? normalizedId
}

export function buildChatModelOptions(
  configuredProviders: Record<string, AIProvider>,
  activeProvider: string,
  activeModel: string,
): ModelOption[] {
  const options = Object.values(configuredProviders).flatMap((configuredProvider) =>
    configuredProvider.enabled ? configuredProvider.models
      .filter((configuredModel) => configuredModel.enabled)
      .map((configuredModel) => ({
        id: `${configuredProvider.id}/${configuredModel.id}`,
        name: formatConfiguredModelName(configuredModel.id, configuredModel.name),
        providerId: configuredProvider.id,
        providerName: configuredProvider.name,
        capabilities: configuredModel.capabilities as ModelOption['capabilities'],
      }))
      : []
  )

  const normalizedProvider = activeProvider.trim()
  const normalizedModel = activeModel.trim()
  const activeId = normalizedProvider && normalizedModel
    ? `${normalizedProvider}/${normalizedModel}`
    : ''
  if (!activeId || options.some((option) => option.id === activeId)) return options

  const configuredProvider = configuredProviders[normalizedProvider]
  const configuredModel = configuredProvider?.models.find((candidate) => candidate.id === normalizedModel)
  const providerInfo = getAgentProviderInfo(normalizedProvider)
  return [
    ...options,
    {
      id: activeId,
      name: formatConfiguredModelName(normalizedModel, configuredModel?.name),
      providerId: normalizedProvider,
      providerName: configuredProvider?.name || providerInfo?.displayName || normalizedProvider,
      capabilities: (configuredModel?.capabilities ?? []) as ModelOption['capabilities'],
    },
  ]
}

export function ChatHeader() {
  const { session } = useSession()
  const { db, scopeKey } = useSolidDatabase()
  const { toast } = useToast()
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const selectedThreadId = useChatStore((state) => state.selectedThreadId)
  const selectChat = useChatStore((state) => state.selectChat)
  const selectThread = useChatStore((state) => state.selectThread)
  const [isAgentDialogOpen, setIsAgentDialogOpen] = useState(false)
  const [isModelDialogOpen, setIsModelDialogOpen] = useState(false)
  const isCompactViewport = useCompactViewport()
  const [agentNameDraft, setAgentNameDraft] = useState('')
  const [aiRuntimeLocationDraft, setAiRuntimeLocationDraft] = useState<AgentAiRuntimeLocation>('client')
  const [reasoningEffortDraft, setReasoningEffortDraft] = useState<AgentReasoningEffort>(DEFAULT_AGENT_REASONING_EFFORT ?? 'auto')
  const openAgentMethod = useOpenAgentMethod()
  const [modelDraft, setModelDraft] = useState('')
  const [executionDeviceDraft, setExecutionDeviceDraft] = useState('')
  const [executionDeviceOptions, setExecutionDeviceOptions] = useState<Array<{
    kind: 'pod-worker' | 'paired-node'
    deviceId: string
    label: string
    origin?: string
    online?: boolean
  }>>([])

  const { data: chats } = useChatList()
  const hostCatalog = useHostSessionsCatalog()
  const resolvedChats = useMemo(() => {
    const podChats = chats ?? []
    const catalogChats = buildHostHarnessCatalogChats(hostCatalog.entries, podChats)
    return catalogChats.length > 0 ? [...podChats, ...catalogChats] : podChats
  }, [chats, hostCatalog.entries])
  const chat = useMemo(
    () => resolvedChats.find((c) => c.id === selectedChatId) ?? null,
    [resolvedChats, selectedChatId],
  )
  const isActiveCatalogOnly = isCatalogOnlyHostHarnessChat(chat)
  const activeCatalogHarnessId = isActiveCatalogOnly ? readChatHarnessId(chat) : null
  const activeHarnessCatalog = useHostSessionsCatalog({
    harness: activeCatalogHarnessId,
    enabled: Boolean(activeCatalogHarnessId),
  })
  const activeCatalogEntries = useMemo(() => {
    if (!isActiveCatalogOnly) return hostCatalog.entries
    return activeHarnessCatalog.entries.length > 0 || activeHarnessCatalog.hasResolved
      ? activeHarnessCatalog.entries
      : hostCatalog.entries
  }, [activeHarnessCatalog.entries, activeHarnessCatalog.hasResolved, hostCatalog.entries, isActiveCatalogOnly])
  const { data: podThreads = [] } = useThreadList(selectedChatId || '', {
    enabled: Boolean(selectedChatId) && !isActiveCatalogOnly,
  })
  const favoriteThreadIds = useStarredThreadFavoriteIds()
  const catalogStarState = useCatalogStarState(isActiveCatalogOnly ? scopeKey : null)
  const [podStarOverrides, setPodStarOverrides] = useState<Map<string, boolean>>(() => new Map())
  const draftSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.drafts[selectedThreadId] ?? null : null))
  const promotedSession = useDraftHostSessionStore((state) => (selectedThreadId ? state.promoted[selectedThreadId] ?? null : null))
  const threads = useMemo(() => {
    const baseThreads = !isActiveCatalogOnly
      ? (podStarOverrides.size === 0
          ? podThreads
          : podThreads.map((row) => (
              row.id && podStarOverrides.has(row.id)
                ? { ...row, starred: podStarOverrides.get(row.id)! }
                : row
            )))
      : (() => {
          const harnessId = readChatHarnessId(chat)
          if (!harnessId) return []
          const built = buildHostHarnessCatalogThreads(activeCatalogEntries, harnessId, selectedChatId)
          if (favoriteThreadIds.size === 0 && catalogStarState.cachedIds.size === 0 && catalogStarState.overrides.size === 0) {
            return built
          }
          return built.map((row) => {
            if (!row.id) return row
            const starred = resolveCatalogThreadStarred(
              row.id,
              favoriteThreadIds,
              catalogStarState.cachedIds,
              catalogStarState.overrides,
            )
            return starred === Boolean(row.starred) ? row : { ...row, starred }
          })
        })()
    if (draftSession) return [draftHostSessionToThreadRow(draftSession), ...baseThreads]
    if (promotedSession && !baseThreads.some((row) => chatThreadRefsMatch(row.id, promotedSession.sessionKey))) {
      const promotedRow = promotedHostSessionToThreadRow(promotedSession)
      const starred = isActiveCatalogOnly
        ? resolveCatalogThreadStarred(
            promotedSession.sessionKey,
            favoriteThreadIds,
            catalogStarState.cachedIds,
            catalogStarState.overrides,
          )
        : Boolean(promotedRow.starred)
      return [starred === Boolean(promotedRow.starred) ? promotedRow : { ...promotedRow, starred }, ...baseThreads]
    }
    return baseThreads
  }, [activeCatalogEntries, catalogStarState.cachedIds, catalogStarState.overrides, chat, draftSession, favoriteThreadIds, isActiveCatalogOnly, podStarOverrides, podThreads, promotedSession, selectedChatId])

  useEffect(() => {
    if (!isActiveCatalogOnly || catalogStarState.overrides.size === 0) return
    for (const [id, overrideStarred] of catalogStarState.overrides.entries()) {
      if (favoriteThreadIds.has(id) === overrideStarred) {
        setCatalogStarOverride(scopeKey, id, null)
      }
    }
  }, [catalogStarState.overrides, favoriteThreadIds, isActiveCatalogOnly, scopeKey])

  useEffect(() => {
    if (podStarOverrides.size === 0) return
    setPodStarOverrides((prev) => {
      let changed = false
      const next = new Map(prev)
      for (const [id, overrideStarred] of prev.entries()) {
        const podRow = podThreads.find((row) => chatThreadRefsMatch(row.id, id))
        if (!podRow || Boolean(podRow.starred) === overrideStarred) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [podStarOverrides.size, podThreads])
  const mutations = useChatMutations()
  const { providers: configuredProviders, builtinDirectory: configuredBuiltinDirectory } = useModelServices()
  const isSecretaryChat = isLinxDefaultSecretaryChat(chat) || selectedChatId === LINX_DEFAULT_SECRETARY.chatId
  const isMultiSessionWorker = useMemo(
    () => isActiveCatalogOnly || resolveIsMultiSessionWorkerChat(chat, threads, { isSecretary: isSecretaryChat }),
    [chat, isActiveCatalogOnly, isSecretaryChat, threads],
  )
  const activeHostSessionThread = useMemo(() => {
    if (!isMultiSessionWorker || !selectedThreadId) return null
    return threads.find((thread) => chatThreadRefsMatch(thread.id, selectedThreadId)) ?? null
  }, [isMultiSessionWorker, selectedThreadId, threads])
  const activeHostSessionMeta = useMemo(
    () => (activeHostSessionThread ? parseHostSessionThreadMeta(activeHostSessionThread) : null),
    [activeHostSessionThread],
  )
  const activeHostSessionCapabilities = useMemo(
    () => (activeHostSessionThread ? getHostHarnessControlCapabilities(activeHostSessionThread, chat) : null),
    [activeHostSessionThread, chat],
  )
  const activeHostSessionBadge = activeHostSessionCapabilities
    ? getHostHarnessStatusBadgeKind(activeHostSessionCapabilities)
    : null
  const activeHostSessionKey = useMemo(() => {
    const protocol = readHostHarnessRecord(activeHostSessionThread?.metadata)
    const fromProtocol = typeof protocol?.sessionKey === 'string' && protocol.sessionKey.trim()
      ? protocol.sessionKey.trim()
      : null
    return fromProtocol ?? (activeHostSessionThread?.id?.trim() || null)
  }, [activeHostSessionThread])
  const activeCatalogEntry = useMemo(
    () => (activeHostSessionKey
      ? (isActiveCatalogOnly
          ? activeHarnessCatalog.entries.find((entry) => entry.sessionKey === activeHostSessionKey)
            ?? hostCatalog.entries.find((entry) => entry.sessionKey === activeHostSessionKey)
          : hostCatalog.entries.find((entry) => entry.sessionKey === activeHostSessionKey))
        ?? null
      : null),
    [activeHarnessCatalog.entries, activeHostSessionKey, hostCatalog.entries, isActiveCatalogOnly],
  )
  const podBaseUrl = useMemo(() => (db ? resolveCurrentPodBaseUrl(db) : null), [db])
  const podSessionIdentity = `${scopeKey ?? ''}::${podBaseUrl ?? ''}`
  const [superAgentPending, setSuperAgentPending] = useState<{
    sessionKey: string
    action: 'promote' | 'demote'
  } | null>(null)
  const superAgentPendingAction = superAgentPending && activeHostSessionKey && superAgentPending.sessionKey === activeHostSessionKey
    ? superAgentPending.action
    : null
  const [superAgentOverrides, setSuperAgentOverrides] = useState<Map<string, HostSessionSuperAgentState>>(() => new Map())
  const [podSuperAgentBindings, setPodSuperAgentBindings] = useState<Map<string, HostSessionSuperAgentState>>(() => new Map())
  const [isPromoteDialogOpen, setIsPromoteDialogOpen] = useState(false)
  const [promoteDialogMode, setPromoteDialogMode] = useState<'in-place' | 'fork'>('in-place')
  const [discoveredRoadmaps, setDiscoveredRoadmaps] = useState<string[]>([])
  const [roadmapsLoading, setRoadmapsLoading] = useState(false)
  const [roadmapInput, setRoadmapInput] = useState('')
  const [roadmapValidationError, setRoadmapValidationError] = useState<string | null>(null)
  const bindingsRequestSeqRef = useRef(0)
  const roadmapDiscoverySeqRef = useRef(0)
  const roadmapAbortRef = useRef<AbortController | null>(null)
  const activeDbRef = useRef(db)
  activeDbRef.current = db
  const activePodIdentityRef = useRef(podSessionIdentity)
  activePodIdentityRef.current = podSessionIdentity
  const activeHostSessionKeyRef = useRef(activeHostSessionKey)
  activeHostSessionKeyRef.current = activeHostSessionKey
  const prevPodIdentityRef = useRef(podSessionIdentity)

  useEffect(() => {
    if (prevPodIdentityRef.current === podSessionIdentity) return
    prevPodIdentityRef.current = podSessionIdentity
    bindingsRequestSeqRef.current += 1
    setPodSuperAgentBindings((prev) => (prev.size === 0 ? prev : new Map()))
    setSuperAgentOverrides((prev) => (prev.size === 0 ? prev : new Map()))
  }, [podSessionIdentity])

  useEffect(() => {
    roadmapDiscoverySeqRef.current += 1
    roadmapAbortRef.current?.abort()
    roadmapAbortRef.current = null
    setIsPromoteDialogOpen((prev) => (prev ? false : prev))
    setPromoteDialogMode((prev) => (prev === 'in-place' ? prev : 'in-place'))
    setDiscoveredRoadmaps((prev) => (prev.length === 0 ? prev : []))
    setRoadmapsLoading((prev) => (prev ? false : prev))
    setRoadmapInput((prev) => (prev === '' ? prev : ''))
    setRoadmapValidationError((prev) => (prev === null ? prev : null))
  }, [activeHostSessionKey, podSessionIdentity])

  useEffect(() => {
    return () => {
      roadmapDiscoverySeqRef.current += 1
      roadmapAbortRef.current?.abort()
      roadmapAbortRef.current = null
    }
  }, [])

  const refreshSuperAgentBindings = useCallback(async () => {
    const requestDb = activeDbRef.current
    if (!requestDb || !isMultiSessionWorker || isSecretaryChat) return
    const requestSeq = bindingsRequestSeqRef.current + 1
    bindingsRequestSeqRef.current = requestSeq
    const requestIdentity = podSessionIdentity
    try {
      const next = await listSuperAgentBindings(requestDb)
      if (bindingsRequestSeqRef.current !== requestSeq || activePodIdentityRef.current !== requestIdentity) return
      setPodSuperAgentBindings(next)
      setSuperAgentOverrides((prev) => {
        if (prev.size === 0) return prev
        const copy = new Map(prev)
        let changed = false
        for (const [key, podState] of next.entries()) {
          const override = copy.get(key)
          if (!override) continue
          const podTime = podState.updatedAt ? Date.parse(podState.updatedAt) : Number.NaN
          const overrideTime = override.updatedAt ? Date.parse(override.updatedAt) : Number.NaN
          if (!Number.isFinite(podTime) || !Number.isFinite(overrideTime) || podTime >= overrideTime) {
            copy.delete(key)
            changed = true
          }
        }
        return changed ? copy : prev
      })
    } catch {
      // Best-effort Pod read; retain last known state.
    }
  }, [isMultiSessionWorker, isSecretaryChat, podSessionIdentity])

  const hasDatabase = Boolean(db)
  useEffect(() => {
    if (!hasDatabase || !isMultiSessionWorker || isSecretaryChat) return
    void refreshSuperAgentBindings()
  }, [hasDatabase, isMultiSessionWorker, isSecretaryChat, activeHostSessionKey, refreshSuperAgentBindings])

  const activeSuperAgentState = useMemo(() => {
    if (!activeHostSessionKey) return null
    return (
      superAgentOverrides.get(activeHostSessionKey)
      ?? podSuperAgentBindings.get(activeHostSessionKey)
      ?? activeCatalogEntry?.superagent
      ?? null
    )
  }, [activeCatalogEntry?.superagent, activeHostSessionKey, podSuperAgentBindings, superAgentOverrides])

  useEffect(() => {
    if (!hasDatabase || !isMultiSessionWorker || isSecretaryChat) return
    if (activeSuperAgentState?.alignmentStatus !== 'pending' && activeSuperAgentState?.alignmentStatus !== 'queued') {
      return
    }
    const timer = window.setInterval(() => {
      void refreshSuperAgentBindings()
    }, SUPERAGENT_BINDING_POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [activeSuperAgentState?.alignmentStatus, hasDatabase, isMultiSessionWorker, isSecretaryChat, refreshSuperAgentBindings])

  const openPromoteDialog = useCallback((initialMode: 'in-place' | 'fork') => {
    const podBase = activeDbRef.current ? resolveCurrentPodBaseUrl(activeDbRef.current) : null
    const discoverySeq = roadmapDiscoverySeqRef.current + 1
    roadmapDiscoverySeqRef.current = discoverySeq
    roadmapAbortRef.current?.abort()
    roadmapAbortRef.current = null
    setPromoteDialogMode(initialMode)
    setRoadmapValidationError(null)
    setRoadmapInput(
      activeSuperAgentState?.roadmapUrl
        ? formatPodRelativeRoadmapPath(activeSuperAgentState.roadmapUrl, podBase)
        : '',
    )
    setDiscoveredRoadmaps([])
    setIsPromoteDialogOpen(true)
    if (!podBase || typeof session.fetch !== 'function') {
      setRoadmapsLoading(false)
      return
    }
    const controller = new AbortController()
    roadmapAbortRef.current = controller
    const requestSessionKey = activeHostSessionKey
    const requestIdentity = podSessionIdentity
    setRoadmapsLoading(true)
    const authFetch = session.fetch.bind(session) as typeof fetch
    void discoverPodRoadmapUrls(podBase, authFetch, { signal: controller.signal })
      .then((found) => {
        if (
          roadmapDiscoverySeqRef.current !== discoverySeq
          || controller.signal.aborted
          || activeHostSessionKeyRef.current !== requestSessionKey
          || activePodIdentityRef.current !== requestIdentity
        ) {
          return
        }
        setDiscoveredRoadmaps(found)
      })
      .finally(() => {
        if (roadmapDiscoverySeqRef.current === discoverySeq) {
          setRoadmapsLoading(false)
          if (roadmapAbortRef.current === controller) roadmapAbortRef.current = null
        }
      })
  }, [activeHostSessionKey, activeSuperAgentState?.roadmapUrl, podSessionIdentity, session])

  const handleConfirmPromoteHostSession = useCallback(async (mode: 'in-place' | 'fork') => {
    const sessionKey = activeHostSessionKey
    if (!sessionKey) return
    if (mode !== 'fork' && !activeHostSessionCapabilities?.resumable) return
    const requestDb = activeDbRef.current
    const requestIdentity = podSessionIdentity
    const podBase = requestDb ? resolveCurrentPodBaseUrl(requestDb) : null
    const ownerWebId = session.info?.webId?.trim() || ''
    if (!requestDb || !podBase || !ownerWebId) {
      toast({ title: '无法晋升', description: '未能解析 Pod 地址或登录身份。', variant: 'destructive' })
      return
    }
    const trimmedRoadmap = roadmapInput.trim()
    if (trimmedRoadmap && !validatePodRoadmapUrl(trimmedRoadmap, podBase)) {
      setRoadmapValidationError('ROADMAP 路径必须位于当前 Pod 同源根路径内，且不能包含越级路径或控制字符。')
      return
    }
    const gatewayOrigin = mode === 'fork' ? resolveXpodApiOrigin(podBase, ownerWebId) : null
    if (mode === 'fork' && !gatewayOrigin) {
      toast({ title: '无法 Fork 晋升', description: '未能解析网关地址。', variant: 'destructive' })
      return
    }

    const protocol = readHostHarnessRecord(activeHostSessionThread?.metadata)
    const harnessId = activeCatalogEntry?.harnessId?.trim()
      || (typeof protocol?.harnessId === 'string' ? protocol.harnessId.trim() : '')
      || readChatHarnessId(chat)
      || 'unknown'
    const deviceId = activeCatalogEntry?.deviceId?.trim()
      || (typeof protocol?.deviceId === 'string' ? protocol.deviceId.trim() : '')
      || 'unknown'
    const nativeSessionId = activeCatalogEntry?.nativeSessionId?.trim()
      || (typeof protocol?.nativeSessionId === 'string' ? protocol.nativeSessionId.trim() : '')
      || sessionKey
    const title = activeHostSessionMeta?.title || activeCatalogEntry?.title || undefined
    const cwd = activeHostSessionMeta?.cwd || activeCatalogEntry?.cwd || undefined

    setRoadmapValidationError(null)
    setSuperAgentPending({ sessionKey, action: 'promote' })
    try {
      const result = await promoteSuperAgentBinding({
        db: requestDb,
        ownerWebId,
        podBaseUrl: podBase,
        sessionKey,
        harnessId,
        deviceId,
        nativeSessionId,
        resumable: Boolean(activeHostSessionCapabilities?.resumable),
        title,
        cwd,
        roadmapUrl: trimmedRoadmap || undefined,
        mode,
        ...(mode === 'fork' && gatewayOrigin
          ? { fork: { gatewayOrigin, session } }
          : {}),
      })
      if (!result.ok) {
        toast({
          title: result.queued ? 'Fork 已排队' : '未完成 Fork 晋升',
          description: result.message,
          variant: result.queued ? 'default' : 'destructive',
        })
        return
      }
      if (activePodIdentityRef.current === requestIdentity) {
        setSuperAgentOverrides((prev) => {
          const copy = new Map(prev)
          copy.set(result.targetSessionKey, result.binding)
          return copy
        })
        setPodSuperAgentBindings((prev) => {
          const copy = new Map(prev)
          copy.set(result.targetSessionKey, result.binding)
          return copy
        })
        void refreshSuperAgentBindings()
      }
      if (activeHostSessionKeyRef.current === sessionKey && activePodIdentityRef.current === requestIdentity) {
        setIsPromoteDialogOpen(false)
      }
      if (mode === 'fork') {
        hostCatalog.refetch()
        if (activeCatalogHarnessId) activeHarnessCatalog.refetch()
        toast({
          title: '已 Fork 并写入 SuperAgent 绑定',
          description: `已为新分支 ${result.targetSessionKey} 创建绑定，等待本机 xpod worker 对齐（原会话未修改）。`,
        })
      } else {
        toast({
          title: '已写入 SuperAgent 绑定',
          description: '状态已设为“等待本机对齐”，本机 xpod worker 将自动完成对齐。',
        })
      }
    } catch (error) {
      toast({
        title: '晋升失败',
        description: error instanceof Error ? error.message : '请稍后重试。',
        variant: 'destructive',
      })
    } finally {
      setSuperAgentPending((prev) => (prev?.sessionKey === sessionKey ? null : prev))
    }
  }, [
    activeCatalogEntry?.cwd,
    activeCatalogEntry?.deviceId,
    activeCatalogEntry?.harnessId,
    activeCatalogEntry?.nativeSessionId,
    activeCatalogEntry?.title,
    activeCatalogHarnessId,
    activeHarnessCatalog,
    activeHostSessionCapabilities?.resumable,
    activeHostSessionKey,
    activeHostSessionMeta?.cwd,
    activeHostSessionMeta?.title,
    activeHostSessionThread?.metadata,
    chat,
    hostCatalog,
    podSessionIdentity,
    refreshSuperAgentBindings,
    roadmapInput,
    session,
    toast,
  ])

  const handleDemoteHostSession = useCallback(async () => {
    const sessionKey = activeHostSessionKey
    const requestDb = activeDbRef.current
    const requestIdentity = podSessionIdentity
    if (!sessionKey || !requestDb) return
    setSuperAgentPending({ sessionKey, action: 'demote' })
    try {
      const next = await demoteSuperAgentBinding({ db: requestDb, sessionKey })
      if (activePodIdentityRef.current === requestIdentity) {
        setSuperAgentOverrides((prev) => {
          const copy = new Map(prev)
          copy.set(sessionKey, next)
          return copy
        })
        setPodSuperAgentBindings((prev) => {
          const copy = new Map(prev)
          copy.set(sessionKey, next)
          return copy
        })
        void refreshSuperAgentBindings()
      }
      toast({ title: '已取消 SuperAgent 晋升', description: '已直接更新 Pod 绑定，等待本机同步。' })
    } catch (error) {
      toast({
        title: '取消晋升失败',
        description: error instanceof Error ? error.message : '请稍后重试。',
        variant: 'destructive',
      })
    } finally {
      setSuperAgentPending((prev) => (prev?.sessionKey === sessionKey ? null : prev))
    }
  }, [activeHostSessionKey, podSessionIdentity, refreshSuperAgentBindings, toast])
  const isActiveDraftHostSession = Boolean(
    activeHostSessionThread?.id && (draftSession || isDraftHostSessionId(activeHostSessionThread.id)),
  )
  const handleToggleHostSessionStar = useCallback(async () => {
    if (!selectedChatId || !activeHostSessionThread?.id || !activeHostSessionMeta || isActiveDraftHostSession) return
    const threadId = activeHostSessionThread.id
    const currentStarred = activeHostSessionMeta.starred
    const nextStarred = !currentStarred
    if (isActiveCatalogOnly) {
      setCatalogStarOverride(scopeKey, threadId, nextStarred)
    } else {
      setPodStarOverrides((prev) => {
        const next = new Map(prev)
        next.set(threadId, nextStarred)
        return next
      })
    }
    try {
      if (isActiveCatalogOnly) {
        const threadTitle = typeof activeHostSessionThread.title === 'string' && activeHostSessionThread.title.trim()
          ? activeHostSessionThread.title.trim()
          : undefined
        await favoriteHooks.onStarredChange('thread', threadId, nextStarred, {
          title: threadTitle ?? threadId,
          searchText: threadTitle ?? undefined,
          chatId: selectedChatId,
          chatTitle: chat?.title ?? undefined,
          threadId,
        })
        writeCachedCatalogStarredId(scopeKey, threadId, nextStarred)
        setCatalogStarOverride(scopeKey, threadId, favoriteThreadIds.has(threadId) === nextStarred ? null : nextStarred)
      } else {
        await mutations.toggleThreadStar.mutateAsync({ id: threadId, chatId: selectedChatId, currentStarred })
        patchCachedHostSessionThreadStar(scopeKey, selectedChatId, threadId, nextStarred)
      }
    } catch (error) {
      if (isActiveCatalogOnly) {
        setCatalogStarOverride(scopeKey, threadId, null)
      } else {
        setPodStarOverrides((prev) => {
          if (!prev.has(threadId)) return prev
          const next = new Map(prev)
          next.delete(threadId)
          return next
        })
      }
      console.error('Toggle host session star failed:', error)
      toast({ description: '没能保存收藏，请稍后再试。', variant: 'destructive' })
    }
  }, [activeHostSessionMeta, activeHostSessionThread, chat?.title, favoriteThreadIds, isActiveCatalogOnly, isActiveDraftHostSession, mutations.toggleThreadStar, scopeKey, selectedChatId, toast])
  const backToSessionList = isMultiSessionWorker && Boolean(selectedThreadId)

  const participantList = useMemo(
    () => Array.from(new Set(toStringArray(chat?.participants))),
    [chat?.participants],
  )
  const counterparts = participantList.filter((participant) => participant !== session.info.webId)
  const contactUri = getPrimaryParticipantUri(chat, session.info.webId)
  const { data: contact, refresh: refreshContact } = useEntity(contactResource, contactUri)
  const isGroup = counterparts.length > 1 || hasMemberRoles(chat?.metadata) || hasMatrixRoomMetadata(chat?.metadata) || Boolean(contact && isGroupContact(contact))
  const memberCount = Math.max(participantList.length, counterparts.length + 1, 1)
  const agentUri = contact && isAgentContact(contact) ? contact.about : null
  const { data: agent, refresh: refreshAgent } = useEntity(agentResource, agentUri)
  const stagedSecretaryAgent = isLinxDefaultSecretaryChat(chat)
    ? agentCollection.get(LINX_DEFAULT_SECRETARY.agentId)
    : null
  const resolvedAgent = agent ?? stagedSecretaryAgent ?? null
  // While the agent row is still loading, fall back to the chat's own title rather than a placeholder.
  const isAssistant = !isGroup && Boolean(resolvedAgent || isLinxDefaultSecretaryChat(chat))
  const storedName = (typeof resolvedAgent?.name === 'string' && resolvedAgent.name) || chat?.title || '助手'
  // Same naming as the chat list: legacy default names show as “LinX 助手”.
  // Human chats: remark (alias) -> contact name -> chat title.
  const contactLabel = !isAssistant && !isGroup
    ? ((typeof contact?.alias === 'string' && contact.alias.trim()) || (typeof contact?.name === 'string' && contact.name.trim()) || '')
    : ''
  const displayName = isAssistant ? displayAssistantName(storedName) : (contactLabel || storedName)
  const headerDisplayTitle = activeHostSessionMeta?.title || displayName
  const headerAvatarUrl = resolvedAgent?.avatarUrl?.trim()
    || (isSecretaryChat
      ? LINX_ASSISTANT_DEFAULT_AVATAR_URL
      : isMultiSessionWorker
        ? resolveHostHarnessIconUrl({ metadata: chat?.metadata, title: displayName }) ?? undefined
        : undefined)
  const threadSchedule = useThreadSchedule(isAssistant ? selectedThreadId : null)
  const scheduleLabel = useMemo(
    () => describeScheduleRepeat(threadSchedule.schedule)?.label ?? null,
    [threadSchedule.schedule],
  )
  const activeThread = useMemo(
    () => (selectedThreadId ? threads.find((thread) => chatThreadRefsMatch(thread.id, selectedThreadId)) ?? null : null),
    [selectedThreadId, threads],
  )
  const activeExecutionDevice = useMemo(
    () => readThreadExecutionDevice(activeThread?.metadata),
    [activeThread?.metadata],
  )
  const agentId = typeof resolvedAgent?.id === 'string' && resolvedAgent.id.length > 0
    ? resolvedAgent.id
    : null
  const contactId = typeof contact?.id === 'string' && contact.id.length > 0
    ? contact.id
    : isLinxDefaultSecretaryChat(chat)
      ? LINX_DEFAULT_SECRETARY.contactId
      : null

  const provider = normalizeAIConfigProviderId(typeof resolvedAgent?.provider === 'string' ? resolvedAgent.provider : '') || LINX_PLATFORM_PROVIDER_ID
  const model = normalizeChatModelId(normalizeAIConfigResourceId(typeof resolvedAgent?.model === 'string' ? resolvedAgent.model : '') || DEFAULT_LINX_PLATFORM_MODEL_ID)
  const agentAiRuntimeLocation = readAgentAiRuntimeLocation((resolvedAgent as Record<string, unknown> | null | undefined)?.metadata)
  const agentReasoningEffort = typeof readAgentReasoningEffort === 'function'
    ? readAgentReasoningEffort((resolvedAgent as Record<string, unknown> | null | undefined)?.metadata)
    : 'auto'
  const configuredModelOptions = useMemo(
    () => buildChatModelOptions(configuredProviders, provider, model),
    [configuredProviders, model, provider],
  )
  const selectedDraftProviderId = useMemo(() => {
    const separator = modelDraft.indexOf('/')
    if (separator > 0) {
      const candidate = modelDraft.slice(0, separator)
      if (configuredProviders[candidate] || getAgentProviderInfo(candidate)) return candidate
    }
    return findAgentProviderForModel(modelDraft)
  }, [configuredProviders, modelDraft])
  const draftProviderName = selectedDraftProviderId
    ? configuredProviders[selectedDraftProviderId]?.name || getAgentProviderInfo(selectedDraftProviderId)?.displayName
    : null
  const isSavingAgentProfile = mutations.updateAgentProfile.isPending
  const isSavingModel = mutations.updateAgentModel.isPending

  useEffect(() => {
    if (!isAgentDialogOpen) return
    setAgentNameDraft((resolvedAgent?.name as string) || chat?.title || '')
    setAiRuntimeLocationDraft(agentAiRuntimeLocation)
  }, [resolvedAgent?.name, agentAiRuntimeLocation, chat?.title, isAgentDialogOpen])

  useEffect(() => {
    if (!isModelDialogOpen) return
    setModelDraft(`${provider}/${model}`)
    setAiRuntimeLocationDraft(agentAiRuntimeLocation)
    setReasoningEffortDraft(agentReasoningEffort)
    setExecutionDeviceDraft(activeExecutionDevice?.deviceId ?? '')
  }, [activeExecutionDevice?.deviceId, agentAiRuntimeLocation, agentReasoningEffort, isModelDialogOpen, model, provider])

  useEffect(() => {
    if (!isModelDialogOpen || typeof session.fetch !== 'function' || !podBaseUrl) return
    let cancelled = false
    const authFetch = session.fetch.bind(session) as typeof fetch
    const apiOrigin = resolveXpodApiOrigin(podBaseUrl, session.info?.webId)
    const workerClient = new PodWorkerTasksClient({ podUrl: podBaseUrl, authFetch })
    const tasksClient = apiOrigin ? new XpodTasksClient({ apiOrigin, podUrl: podBaseUrl, authFetch }) : null
    void Promise.all([
      workerClient.listTargets([]).catch(() => []),
      tasksClient ? tasksClient.discoverExecutionNodes().then((res) => res.nodes).catch(() => []) : Promise.resolve([]),
    ]).then(([workers, nodes]) => {
      if (cancelled) return
      const byDevice = new Map<string, {
        kind: 'pod-worker' | 'paired-node'
        deviceId: string
        label: string
        origin?: string
        online?: boolean
      }>()
      for (const worker of workers) {
        const existing = byDevice.get(worker.deviceId)
        const online = isPodWorkerRunning(worker)
        if (!existing) {
          byDevice.set(worker.deviceId, {
            kind: 'pod-worker',
            deviceId: worker.deviceId,
            label: worker.deviceLabel || worker.deviceId,
            online,
          })
        } else {
          if (existing.label === existing.deviceId && worker.deviceLabel) existing.label = worker.deviceLabel
          if (online === true) existing.online = true
        }
      }
      for (const node of nodes) {
        if (byDevice.has(node.deviceId)) continue
        byDevice.set(node.deviceId, {
          kind: 'paired-node',
          deviceId: node.deviceId,
          label: node.label || node.deviceId,
          ...(node.origin ? { origin: node.origin } : {}),
          online: node.online,
        })
      }
      setExecutionDeviceOptions([...byDevice.values()])
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [isModelDialogOpen, podBaseUrl, session])

  const handleOpenAgentDialog = useCallback(() => {
    if (!agentId || !selectedChatId) {
      toast({
        title: '当前聊天没有可编辑的助手',
        description: '请先创建 AI 聊天，再修改助手设置。',
      })
      return
    }
    setIsAgentDialogOpen(true)
  }, [agentId, selectedChatId, toast])

  const handleOpenModelDialog = useCallback(() => {
    if (!agentId || !selectedChatId) {
      toast({
        title: '当前聊天没有可编辑的模型',
        description: '请先创建 AI 聊天，再修改模型设置。',
      })
      return
    }
    setIsModelDialogOpen(true)
  }, [agentId, selectedChatId, toast])

  const executionConditionsRequest = useChatStore((state) => state.executionConditionsRequest)
  const lastExecutionConditionsRequest = useRef(executionConditionsRequest)
  useEffect(() => {
    if (executionConditionsRequest === lastExecutionConditionsRequest.current) return
    lastExecutionConditionsRequest.current = executionConditionsRequest
    handleOpenModelDialog()
  }, [executionConditionsRequest, handleOpenModelDialog])

  const handleSaveAgentProfile = useCallback(async () => {
    if (!agentId || !selectedChatId) return

    const normalizedName = agentNameDraft.trim()
    if (!normalizedName) {
      toast({
        title: '助手名称不能为空',
      })
      return
    }

    try {
      await mutations.updateAgentProfile.mutateAsync({
        agentId,
        currentAgent: resolvedAgent ?? undefined,
        name: normalizedName,
        aiRuntimeLocation: agentAiRuntimeLocation,
        chatId: selectedChatId,
        contactId: contactId ?? undefined,
      })
      await Promise.all([
        refreshAgent(),
        contactId ? refreshContact() : Promise.resolve(),
      ])
      setIsAgentDialogOpen(false)
    } catch (error) {
      toast({
        title: '保存助手设置失败',
        description: formatLoginErrorForUser(error, '请稍后重试。'),
      })
    }
  }, [
    resolvedAgent,
    agentId,
    agentNameDraft,
    agentAiRuntimeLocation,
    contactId,
    mutations.updateAgentProfile,
    refreshAgent,
    refreshContact,
    selectedChatId,
    toast,
  ])

  const handleSaveModel = useCallback(async () => {
    if (!agentId || !selectedChatId) return

    const selectedModel = modelDraft.trim()
    if (!selectedModel) {
      toast({
        title: '请先选择模型',
      })
      return
    }

    const separator = selectedModel.indexOf('/')
    const explicitProvider = separator > 0 ? selectedModel.slice(0, separator) : ''
    const knownProvider = explicitProvider && (configuredProviders[explicitProvider] || getAgentProviderInfo(explicitProvider))
    const normalizedModel = knownProvider
      ? selectedModel.slice(separator + 1)
      : selectedModel
    const nextProvider = knownProvider
      ? explicitProvider
      : findAgentProviderForModel(normalizedModel)
    if (!nextProvider) {
      toast({
        title: '无法识别模型提供方',
        description: normalizedModel,
      })
      return
    }

    try {
      await mutations.updateAgentModel.mutateAsync({
        agentId,
        currentAgent: resolvedAgent ?? undefined,
        provider: nextProvider,
        model: normalizedModel,
      })
      if (aiRuntimeLocationDraft !== agentAiRuntimeLocation || reasoningEffortDraft !== agentReasoningEffort) {
        await mutations.updateAgentProfile.mutateAsync({
          agentId,
          currentAgent: resolvedAgent ?? undefined,
          name: displayName,
          aiRuntimeLocation: aiRuntimeLocationDraft,
          ...(reasoningEffortDraft !== agentReasoningEffort ? { reasoningEffort: reasoningEffortDraft } : {}),
          chatId: selectedChatId,
          contactId: contactId ?? undefined,
        })
      }
      const previousDeviceId = activeExecutionDevice?.deviceId ?? ''
      if (activeThread?.id && executionDeviceDraft !== previousDeviceId && mutations.updateThread) {
        let nextDevice: ThreadExecutionDevice | null = null
        if (executionDeviceDraft) {
          const picked = executionDeviceOptions.find((option) => option.deviceId === executionDeviceDraft)
          nextDevice = {
            kind: picked?.kind ?? activeExecutionDevice?.kind ?? 'pod-worker',
            deviceId: executionDeviceDraft,
            ...(picked?.label ? { label: picked.label } : activeExecutionDevice?.label ? { label: activeExecutionDevice.label } : {}),
            ...(picked?.origin ? { origin: picked.origin } : {}),
            updatedAt: new Date().toISOString(),
          }
        }
        await mutations.updateThread.mutateAsync({
          id: activeThread.id,
          data: { metadata: writeThreadExecutionDeviceMetadata(activeThread.metadata, nextDevice) },
        })
      }
      await Promise.all([
        refreshAgent(),
        contactId ? refreshContact() : Promise.resolve(),
      ])
      setIsModelDialogOpen(false)
    } catch (error) {
      toast({
        title: '保存模型设置失败',
        description: formatLoginErrorForUser(error, '请稍后重试。'),
      })
    }
  }, [
    resolvedAgent,
    agentId,
    contactId,
    configuredProviders,
    modelDraft,
    aiRuntimeLocationDraft,
    agentAiRuntimeLocation,
    reasoningEffortDraft,
    agentReasoningEffort,
    activeExecutionDevice,
    activeThread,
    executionDeviceDraft,
    executionDeviceOptions,
    displayName,
    mutations.updateAgentProfile,
    mutations.updateAgentModel,
    mutations.updateThread,
    refreshAgent,
    refreshContact,
    selectedChatId,
    toast,
  ])

  return (
    <>
      <div className="flex h-full w-full items-center px-2.5 sm:px-4">
        <div className="flex-1 flex items-center min-w-0">
          {chat ? (
            <Button
              variant="ghost"
              size="icon"
              className="mr-1 h-8 w-8 shrink-0 max-md:h-11 max-md:w-11 md:hidden"
              aria-label={backToSessionList ? '返回会话列表' : '返回聊天列表'}
              onClick={() => {
                navigateChatBack({
                  isCompact: isCompactViewport,
                  backToSessionList,
                  selectChat,
                  selectThread,
                })
              }}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : null}
          {chat ? (
            <>
              <button
                type="button"
                title={isAssistant ? `编辑助手设置：${displayName}` : displayName}
                className="flex min-w-0 max-w-full flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/50 max-md:min-h-11 sm:flex-initial sm:px-2"
                onClick={isAssistant ? handleOpenAgentDialog : undefined}
              >
                <Avatar className="h-8 w-8 shrink-0 border border-border/50 !rounded-sm">
                  <AvatarImage src={headerAvatarUrl} className="!rounded-sm object-cover" />
                  <AvatarFallback className={isAssistant ? '!rounded-sm bg-primary text-primary-foreground text-xs font-semibold' : '!rounded-sm bg-primary/10 text-primary text-xs'}>
                    {avatarTextFor(isAssistant ? 'assistant' : 'person', displayName) || <Bot className="w-4 h-4" />}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 truncate text-left text-sm font-medium sm:flex-initial sm:max-w-[220px]">
                  {headerDisplayTitle}
                  {isGroup ? (
                    <span className="ml-1 font-normal tabular-nums text-muted-foreground">({memberCount})</span>
                  ) : null}
                </span>
              </button>

              {activeHostSessionBadge ? (
                <HostSessionStatusBadge
                  kind={activeHostSessionBadge}
                  reason={activeHostSessionCapabilities?.readonlyReason}
                  className="ml-1.5"
                />
              ) : null}

              {isMultiSessionWorker && !isSecretaryChat && activeHostSessionThread && activeHostSessionMeta && !isActiveDraftHostSession ? (
                <HostSessionSuperAgentControl
                  resumable={Boolean(activeHostSessionCapabilities?.resumable)}
                  canFork={Boolean(activeHostSessionCapabilities?.canFork)}
                  superagent={activeSuperAgentState}
                  pendingAction={superAgentPendingAction}
                  onPromote={() => { openPromoteDialog('in-place') }}
                  onPromoteFork={() => { openPromoteDialog('fork') }}
                  onDemote={() => { void handleDemoteHostSession() }}
                  className="ml-1.5"
                />
              ) : null}

              {activeHostSessionThread && activeHostSessionMeta && !isActiveDraftHostSession ? (
                <button
                  type="button"
                  data-testid="chat-header-star-button"
                  aria-label={activeHostSessionMeta.starred ? '取消收藏' : '收藏'}
                  aria-pressed={activeHostSessionMeta.starred}
                  title={activeHostSessionMeta.starred ? '取消收藏' : '收藏'}
                  onClick={() => {
                    void handleToggleHostSessionStar()
                  }}
                  className="ml-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted/60 max-md:h-11 max-md:w-11"
                >
                  <Star
                    data-testid={activeHostSessionMeta.starred ? 'starred-session-indicator' : undefined}
                    aria-label={activeHostSessionMeta.starred ? '已收藏' : undefined}
                    strokeWidth={1.75}
                    className={activeHostSessionMeta.starred
                      ? 'h-3.5 w-3.5 fill-primary text-primary'
                      : 'h-3.5 w-3.5 text-muted-foreground'}
                  />
                </button>
              ) : null}

              {activeHostSessionMeta?.folderName ? (
                <span
                  title={activeHostSessionMeta.cwd ?? activeHostSessionMeta.folderName}
                  className="ml-2 hidden max-w-[180px] shrink-0 truncate text-xs text-muted-foreground sm:inline"
                >
                  <span>{activeHostSessionMeta.folderName}</span>
                  {activeHostSessionMeta.gitBranch ? (
                    <span className="text-[11px] text-muted-foreground/60"> · {activeHostSessionMeta.gitBranch}</span>
                  ) : null}
                </span>
              ) : null}
              {isAssistant && scheduleLabel ? (
                <span className="ml-2 shrink-0 text-xs text-muted-foreground">{scheduleLabel}</span>
              ) : null}
            </>
          ) : (
            <span className="px-1 text-sm font-medium text-foreground">对话</span>
          )}
        </div>
      </div>

      <Dialog open={isAgentDialogOpen} onOpenChange={setIsAgentDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>助手资料</DialogTitle>
            <DialogDescription>
              {isCompactViewport
                ? '名称会同步到联系人和会话。做事的方法在“我的 AI”里统一编辑，模型和回答深度在“模型与偏好”里。'
                : '名称会同步到联系人和会话。做事的方法在“我的 AI”里统一编辑，模型和运行位置在“模型与偏好”里。'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="chat-header-agent-name">助手名称</Label>
              <Input
                id="chat-header-agent-name"
                value={agentNameDraft}
                onChange={(event) => setAgentNameDraft(event.target.value)}
                placeholder="例如：代码助手"
              />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
              <span className="text-sm font-medium">做事的方法</span>
              <button
                type="button"
                className="text-sm text-primary underline-offset-4 hover:underline max-md:min-h-11"
                onClick={() => {
                  if (!agentId) return
                  setIsAgentDialogOpen(false)
                  openAgentMethod(agentId)
                }}
              >
                在“我的 AI”里编辑
              </button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="max-md:min-h-11" onClick={() => setIsAgentDialogOpen(false)}>
              取消
            </Button>
            <Button className="max-md:min-h-11" onClick={() => void handleSaveAgentProfile()} disabled={isSavingAgentProfile}>
              {isSavingAgentProfile ? '保存中...' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isModelDialogOpen} onOpenChange={setIsModelDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>模型与偏好</DialogTitle>
            <DialogDescription>
              {isCompactViewport
                ? '切换当前助手使用的模型，不会改变助手的名字、头像和聊天记录。'
                : '用哪个模型、在哪里运行。换模型不会改变助手的名字、头像和聊天记录。'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>模型</Label>
              <ModelSelector
                type="chat"
                value={modelDraft}
                onChange={setModelDraft}
                models={configuredModelOptions}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
              />
            </div>
            {draftProviderName ? (
              <p className="text-xs text-muted-foreground">来自：{draftProviderName}</p>
            ) : null}
            {configuredBuiltinDirectory.status === 'failed' ? (
              <p className="text-xs text-muted-foreground">当前默认使用内置模型，也可以切换已连接的模型提供商。</p>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="chat-header-reasoning-effort">回答深度</Label>
              <select
                id="chat-header-reasoning-effort"
                aria-label="回答深度"
                value={reasoningEffortDraft}
                onChange={(event) => setReasoningEffortDraft(
                  typeof normalizeAgentReasoningEffort === 'function'
                    ? normalizeAgentReasoningEffort(event.target.value)
                    : (event.target.value as AgentReasoningEffort),
                )}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:h-11"
              >
                <option value="auto">自动（默认）</option>
                <option value="none">关闭（最快）</option>
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
              </select>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {typeof describeAgentReasoningEffort === 'function' ? describeAgentReasoningEffort(reasoningEffortDraft) : ''}
              </p>
            </div>
            {activeThread?.id ? (
              <div className="space-y-2">
                <Label htmlFor="chat-header-execution-device">执行设备</Label>
                <select
                  id="chat-header-execution-device"
                  aria-label="执行设备"
                  value={executionDeviceDraft}
                  onChange={(event) => setExecutionDeviceDraft(event.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:h-11"
                >
                  <option value="">自动（默认）</option>
                  {executionDeviceDraft && !executionDeviceOptions.some((opt) => opt.deviceId === executionDeviceDraft) ? (
                    <option value={executionDeviceDraft}>
                      {activeExecutionDevice?.label || executionDeviceDraft}
                    </option>
                  ) : null}
                  {executionDeviceOptions.map((option) => (
                    <option key={option.deviceId} value={option.deviceId}>
                      {option.label}{option.online === true ? '（在线）' : option.online === false ? '（离线）' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {!isCompactViewport ? (
              <div className="space-y-2">
                <Label htmlFor="chat-header-ai-runtime-location">在哪里运行</Label>
                <select
                  id="chat-header-ai-runtime-location"
                  aria-label="在哪里运行"
                  value={aiRuntimeLocationDraft}
                  onChange={(event) => setAiRuntimeLocationDraft(event.target.value === 'server' ? 'server' : 'client')}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0"
                >
                  <option value="client">这台设备（默认）</option>
                  <option value="server">你的空间服务</option>
                </select>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {describeAgentWorkspaceAccess(aiRuntimeLocationDraft)}
                </p>
              </div>
            ) : null}

          </div>
          <DialogFooter>
            <Button variant="outline" className="max-md:min-h-11" onClick={() => setIsModelDialogOpen(false)}>
              取消
            </Button>
            <Button className="max-md:min-h-11" onClick={() => void handleSaveModel()} disabled={isSavingModel}>
              {isSavingModel ? '保存中...' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={isPromoteDialogOpen}
        onOpenChange={(open) => {
          if (!open && superAgentPendingAction === 'promote') return
          if (!open) {
            roadmapDiscoverySeqRef.current += 1
            roadmapAbortRef.current?.abort()
            roadmapAbortRef.current = null
            setRoadmapsLoading(false)
          }
          setIsPromoteDialogOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="superagent-promote-dialog">
          <DialogHeader>
            <DialogTitle>
              {activeSuperAgentState?.status === 'promoted'
                ? '重新对齐 SuperAgent'
                : promoteDialogMode === 'fork'
                  ? 'Fork 并晋升为 SuperAgent'
                  : '晋升为 SuperAgent'}
            </DialogTitle>
            <DialogDescription>
              直接向你的 Pod 写入绑定记录，本机 xpod worker 订阅变更后将自动完成对齐。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="superagent-roadmap-input">Roadmap 路径（可选）</Label>
              <Input
                id="superagent-roadmap-input"
                data-testid="superagent-roadmap-input"
                value={roadmapInput}
                onChange={(event) => {
                  setRoadmapInput(event.target.value)
                  if (roadmapValidationError) setRoadmapValidationError(null)
                }}
                placeholder="例如：projects/my-project/ROADMAP.md"
              />
              {roadmapValidationError ? (
                <p className="text-xs text-destructive" data-testid="superagent-roadmap-error">
                  {roadmapValidationError}
                </p>
              ) : null}
              {roadmapsLoading ? (
                <p className="text-xs text-muted-foreground">正在从 Pod 发现 projects/*/ROADMAP.md…</p>
              ) : discoveredRoadmaps.length > 0 ? (
                <div className="space-y-1.5" data-testid="superagent-discovered-roadmaps">
                  <p className="text-xs text-muted-foreground">在 Pod 中发现的 Roadmap：</p>
                  <div className="flex flex-wrap gap-1.5">
                    {discoveredRoadmaps.map((url) => {
                      const rel = formatPodRelativeRoadmapPath(url, podBaseUrl)
                      return (
                        <button
                          key={url}
                          type="button"
                          onClick={() => {
                            setRoadmapInput(rel)
                            setRoadmapValidationError(null)
                          }}
                          className="rounded-md border border-border px-2 py-1 text-xs text-foreground transition-colors hover:border-primary/40 hover:bg-muted/60"
                        >
                          {rel}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  未在 Pod 的 projects/ 下发现 ROADMAP.md，可留空或手动输入同源路径。
                </p>
              )}
            </div>
          </div>
          <DialogFooter className="flex-wrap gap-2">
            <Button
              variant="outline"
              className="max-md:min-h-11"
              onClick={() => setIsPromoteDialogOpen(false)}
              disabled={superAgentPendingAction === 'promote'}
            >
              取消
            </Button>
            {activeHostSessionCapabilities?.canFork ? (
              <Button
                variant={promoteDialogMode === 'fork' ? 'default' : 'outline'}
                data-testid="superagent-confirm-fork-promote"
                className="max-md:min-h-11"
                disabled={superAgentPendingAction === 'promote'}
                onClick={() => { void handleConfirmPromoteHostSession('fork') }}
              >
                {superAgentPendingAction === 'promote' ? '处理中…' : 'Fork 后晋升'}
              </Button>
            ) : null}
            {activeHostSessionCapabilities?.resumable ? (
              <Button
                data-testid="superagent-confirm-promote"
                className="max-md:min-h-11"
                disabled={superAgentPendingAction === 'promote'}
                onClick={() => { void handleConfirmPromoteHostSession('in-place') }}
              >
                {superAgentPendingAction === 'promote'
                  ? '写入中…'
                  : activeSuperAgentState?.status === 'promoted'
                    ? '重新对齐'
                    : '原地晋升'}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
