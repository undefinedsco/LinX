import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { PodWorkerTasksClient, isPodWorkerRunning } from '@/modules/tasks/pod-worker-tasks'
import { resolveXpodApiOrigin, XpodTasksClient } from '@/modules/tasks/xpod-tasks-client'
import {
  readThreadAssistantHarness,
  readThreadExecutionDevice,
  writeThreadAssistantHarnessMetadata,
  writeThreadExecutionDeviceMetadata,
  type ThreadAssistantHarness,
  type ThreadExecutionDevice,
} from '../domain/execution-device'
import { deriveHostHarnessCapabilities } from '../data/host-session-api'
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
  buildHostSessionDevices,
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
import { parseHostSessionThreadMeta } from '../domain/host-session-chat'
import { getHostHarnessControlCapabilities, getHostHarnessStatusBadgeKind } from '../features/conversation/host-harness-conversation'
import { HostSessionStatusBadge } from '../features/conversation/HostSessionControlBar'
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
  const [harnessDraft, setHarnessDraft] = useState('')
  const [harnessDeviceDraft, setHarnessDeviceDraft] = useState('')
  const [harnessModelDraft, setHarnessModelDraft] = useState('')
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
          const built = buildHostHarnessCatalogThreads(hostCatalog.entries, harnessId, selectedChatId)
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
  }, [catalogStarState.cachedIds, catalogStarState.overrides, chat, draftSession, favoriteThreadIds, hostCatalog.entries, isActiveCatalogOnly, podStarOverrides, podThreads, promotedSession, selectedChatId])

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
  const activeAssistantHarness = useMemo(
    () => readThreadAssistantHarness(activeThread?.metadata),
    [activeThread?.metadata],
  )
  const hostHarnesses = useMemo(
    () => deriveHostHarnessCapabilities(hostCatalog.entries, hostCatalog.harnesses),
    [hostCatalog.entries, hostCatalog.harnesses],
  )
  const creatableHostHarnesses = useMemo(
    () => hostHarnesses.filter((harness) => harness.supportsCreate),
    [hostHarnesses],
  )
  const hostDevices = useMemo(
    () => buildHostSessionDevices(hostCatalog.entries),
    [hostCatalog.entries],
  )
  const selectedHarnessCapability = useMemo(
    () => (harnessDraft ? hostHarnesses.find((harness) => harness.harnessId === harnessDraft) ?? null : null),
    [harnessDraft, hostHarnesses],
  )
  const selectedHarnessModels = selectedHarnessCapability?.models ?? []
  const podBaseUrl = useMemo(() => (db ? resolveCurrentPodBaseUrl(db) : null), [db])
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
  const isSavingModel = mutations.updateAgentModel.isPending || Boolean(mutations.updateThread?.isPending)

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
    setHarnessDraft(activeAssistantHarness?.harnessId ?? '')
    setHarnessDeviceDraft(activeAssistantHarness?.deviceId ?? '')
    setHarnessModelDraft(activeAssistantHarness?.model ?? '')
  }, [
    activeAssistantHarness?.deviceId,
    activeAssistantHarness?.harnessId,
    activeAssistantHarness?.model,
    activeExecutionDevice?.deviceId,
    agentAiRuntimeLocation,
    agentReasoningEffort,
    isModelDialogOpen,
    model,
    provider,
  ])

  useEffect(() => {
    if (!isModelDialogOpen || !harnessDraft || harnessDeviceDraft || hostDevices.length === 0) return
    const defaultDevice = hostDevices.find((device) => device.online) ?? hostDevices[0]
    if (defaultDevice) setHarnessDeviceDraft(defaultDevice.deviceId)
  }, [harnessDeviceDraft, harnessDraft, hostDevices, isModelDialogOpen])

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

    if (isAssistant && activeThread?.id && harnessDraft) {
      const nextHarnessId = harnessDraft.trim().toLowerCase()
      const nextDeviceId = harnessDeviceDraft.trim()
      if (!nextDeviceId) {
        toast({
          title: '请先选择执行设备',
        })
        return
      }
      if (!mutations.updateThread) {
        toast({
          title: '保存驱动引擎失败',
          description: '当前对话不支持更新元数据。',
        })
        return
      }
      const sameSessionTarget = Boolean(
        activeAssistantHarness
        && activeAssistantHarness.harnessId === nextHarnessId
        && activeAssistantHarness.deviceId === nextDeviceId,
      )
      const nextModel = harnessModelDraft.trim()
      const pickedDevice = hostDevices.find((device) => device.deviceId === nextDeviceId)
      const pickedModel = selectedHarnessModels.find((option) => option.id === nextModel)
      const nextHarnessName = selectedHarnessCapability?.harnessName
        || (sameSessionTarget ? activeAssistantHarness?.harnessName : undefined)
      const nextDeviceLabel = pickedDevice?.hostName
        || (sameSessionTarget ? activeAssistantHarness?.deviceLabel : undefined)
      const nextModelLabel = nextModel
        ? (pickedModel?.name
            || (sameSessionTarget && nextModel === activeAssistantHarness?.model
              ? activeAssistantHarness?.modelLabel
              : undefined))
        : undefined
      const nextHarness: ThreadAssistantHarness = {
        harnessId: nextHarnessId,
        ...(nextHarnessName ? { harnessName: nextHarnessName } : {}),
        deviceId: nextDeviceId,
        ...(nextDeviceLabel ? { deviceLabel: nextDeviceLabel } : {}),
        ...(nextModel ? { model: nextModel } : {}),
        ...(nextModelLabel ? { modelLabel: nextModelLabel } : {}),
        ...(sameSessionTarget && activeAssistantHarness?.cwd ? { cwd: activeAssistantHarness.cwd } : {}),
        ...(sameSessionTarget && activeAssistantHarness?.sessionKey ? { sessionKey: activeAssistantHarness.sessionKey } : {}),
        ...(sameSessionTarget && activeAssistantHarness?.nativeSessionId ? { nativeSessionId: activeAssistantHarness.nativeSessionId } : {}),
        updatedAt: new Date().toISOString(),
      }
      try {
        await mutations.updateThread.mutateAsync({
          id: activeThread.id,
          data: { metadata: writeThreadAssistantHarnessMetadata(activeThread.metadata, nextHarness) },
        })
        setIsModelDialogOpen(false)
      } catch (error) {
        toast({
          title: '保存模型设置失败',
          description: formatLoginErrorForUser(error, '请稍后重试。'),
        })
      }
      return
    }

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
      const shouldClearAssistantHarness = Boolean(activeAssistantHarness && !harnessDraft)
      const shouldUpdateExecutionDevice = executionDeviceDraft !== previousDeviceId
      if (activeThread?.id && (shouldClearAssistantHarness || shouldUpdateExecutionDevice) && mutations.updateThread) {
        let nextMetadata: unknown = activeThread.metadata
        if (shouldClearAssistantHarness) {
          nextMetadata = writeThreadAssistantHarnessMetadata(nextMetadata, null)
        }
        if (shouldUpdateExecutionDevice) {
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
          nextMetadata = writeThreadExecutionDeviceMetadata(nextMetadata, nextDevice)
        }
        await mutations.updateThread.mutateAsync({
          id: activeThread.id,
          data: { metadata: nextMetadata as Record<string, unknown> },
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
    activeAssistantHarness,
    activeExecutionDevice,
    activeThread,
    executionDeviceDraft,
    executionDeviceOptions,
    harnessDeviceDraft,
    harnessDraft,
    harnessModelDraft,
    hostDevices,
    isAssistant,
    selectedHarnessCapability,
    selectedHarnessModels,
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
            {isAssistant && activeThread?.id ? (
              <div className="space-y-2">
                <Label htmlFor="chat-header-assistant-harness">驱动引擎</Label>
                <select
                  id="chat-header-assistant-harness"
                  aria-label="驱动引擎"
                  value={harnessDraft}
                  onChange={(event) => {
                    const nextId = event.target.value
                    setHarnessDraft(nextId)
                    if (!nextId) return
                    if (nextId === activeAssistantHarness?.harnessId) {
                      setHarnessDeviceDraft(activeAssistantHarness.deviceId)
                      setHarnessModelDraft(activeAssistantHarness.model ?? '')
                    } else {
                      const defaultDevice = hostDevices.find((device) => device.online) ?? hostDevices[0]
                      setHarnessDeviceDraft((current) => (
                        current && hostDevices.some((device) => device.deviceId === current)
                          ? current
                          : (defaultDevice?.deviceId ?? '')
                      ))
                      setHarnessModelDraft('')
                    }
                  }}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:h-11"
                >
                  <option value="">Pi（默认）</option>
                  {harnessDraft && !creatableHostHarnesses.some((harness) => harness.harnessId === harnessDraft) ? (
                    <option value={harnessDraft}>
                      {selectedHarnessCapability?.harnessName || activeAssistantHarness?.harnessName || harnessDraft}
                    </option>
                  ) : null}
                  {creatableHostHarnesses.map((harness) => (
                    <option key={harness.harnessId} value={harness.harnessId}>
                      {harness.harnessName}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {isAssistant && activeThread?.id && harnessDraft ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="chat-header-harness-device">执行设备</Label>
                  <select
                    id="chat-header-harness-device"
                    aria-label="执行设备"
                    value={harnessDeviceDraft}
                    onChange={(event) => setHarnessDeviceDraft(event.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:h-11"
                  >
                    {hostDevices.length === 0 && !harnessDeviceDraft ? (
                      <option value="">暂无可用设备</option>
                    ) : null}
                    {harnessDeviceDraft && !hostDevices.some((device) => device.deviceId === harnessDeviceDraft) ? (
                      <option value={harnessDeviceDraft}>
                        {activeAssistantHarness?.deviceLabel || harnessDeviceDraft}
                      </option>
                    ) : null}
                    {hostDevices.map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.hostName}{device.online ? '（在线）' : '（离线）'}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="chat-header-harness-model">模型</Label>
                  {selectedHarnessModels.length > 0 ? (
                    <select
                      id="chat-header-harness-model"
                      aria-label="模型"
                      value={harnessModelDraft}
                      onChange={(event) => setHarnessModelDraft(event.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 max-md:h-11"
                    >
                      <option value="">默认模型</option>
                      {harnessModelDraft && !selectedHarnessModels.some((option) => option.id === harnessModelDraft) ? (
                        <option value={harnessModelDraft}>
                          {activeAssistantHarness?.modelLabel || harnessModelDraft}
                        </option>
                      ) : null}
                      {selectedHarnessModels.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id="chat-header-harness-model"
                      aria-label="模型"
                      value={harnessModelDraft}
                      onChange={(event) => setHarnessModelDraft(event.target.value)}
                      placeholder="可选：留空使用默认模型"
                      className="h-9 text-sm max-md:h-11"
                    />
                  )}
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {isSecretaryChat
                    ? '由所选设备上的本机订阅 CLI 执行，并自动注入 LinX 助手提示词与内置 Skills（symphony / xpod-cli）。'
                    : '由所选设备上的本机订阅 CLI 执行，并自动注入当前助手提示词。'}
                </p>
              </>
            ) : (
              <>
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
              </>
            )}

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
    </>
  )
}
