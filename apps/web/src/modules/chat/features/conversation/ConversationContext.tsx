import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { displayAssistantName } from '@/lib/assistant-name'
import {
  agentResource,
  contactResource,
  isAgentContact,
  normalizeAIConfigProviderId,
  normalizeAIConfigResourceId,
} from '@undefineds.co/models'
import { useEntity } from '@/lib/data/use-entity'
import { resolveCurrentPodBaseUrl } from '@/lib/data/current-pod-base'
import { buildAgentHomePath } from '@/lib/data/agent-home'
import {
  DEFAULT_LINX_PLATFORM_MODEL_ID,
  LINX_PLATFORM_PROVIDER_ID,
  getAgentProviderInfo,
  normalizeChatModelId,
} from '@/lib/agent-providers'
import { useModelServices } from '@/modules/model-services/data/use-model-services'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import { displayNameOf } from '../../domain/display-name'
import { parseMetadataRecord, readHostHarnessRecord } from '../../domain/host-session-chat'
import { chatThreadRefsMatch } from '../../domain/thread-selection'
import { getPrimaryParticipantUri } from '../../utils/chat-participants'
import { LINX_DEFAULT_SECRETARY, isLinxDefaultSecretaryChat, useChatList, useThreadList } from '../../collections'
import { agentCollection } from '../../contacts-port'
import { isHostHarnessThread } from './host-harness-conversation'

function resolveHostHarnessModelLabel(metadata: unknown): string | null {
  const fromProtocol = readHostHarnessRecord(metadata)?.model
  if (typeof fromProtocol === 'string' && fromProtocol.trim()) return fromProtocol.trim()
  const fromRoot = parseMetadataRecord(metadata)?.model
  if (typeof fromRoot === 'string' && fromRoot.trim()) return fromRoot.trim()
  return null
}

export interface ConversationIdentity {
  chatId: string
  /** ChatKit-store thread id of the topic. */
  threadId: string
  /** Topic resource URI (the AG-UI threadId), once known. */
  threadUri: string | null
  agentId: string | null
  /** The assistant's resource address (used to read and rename it). */
  agentUri: string | null
  agentName: string
  contactId: string | null
  isSecretary: boolean
  isGroup: boolean
  podBaseUrl: string | null
  /** `{agent home}/remembered.ttl`, or null while the agent is unknown. */
  rememberedUrl: string | null
  /** Name@provider of the person, never the raw address. */
  selfName: string
  /** Current model label for assistant chats (e.g. "LinX Lite"), or actual host-harness model, null when unavailable. */
  modelLabel?: string | null
  /** True when the active thread or chat belongs to a host-harness worker session. */
  isHostHarness?: boolean
  /** True when a remote dev host worker has recently announced itself for this Pod. */
  hasConnectedRemoteHost?: boolean
}

const ConversationContext = createContext<ConversationIdentity | null>(null)

export function useConversationIdentity(): ConversationIdentity {
  const value = useContext(ConversationContext)
  if (!value) throw new Error('ConversationContext is missing')
  return value
}

export function useOptionalConversationIdentity(): ConversationIdentity | null {
  return useContext(ConversationContext)
}

/** Who this conversation is with: the assistant, its home folder, the person. */
export function useResolveConversationIdentity(input: {
  chatId: string
  threadId: string
  threadUri: string | null
}): ConversationIdentity {
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const { data: chats } = useChatList()
  const { data: threads = [] } = useThreadList(input.chatId, { enabled: Boolean(input.chatId && input.threadId) })
  const chat = useMemo(() => chats?.find((candidate) => candidate.id === input.chatId) ?? null, [chats, input.chatId])
  const activeThread = useMemo(
    () => (input.threadId ? threads.find((candidate) => chatThreadRefsMatch(candidate.id, input.threadId)) ?? null : null),
    [input.threadId, threads],
  )
  const isHostHarness = useMemo(() => isHostHarnessThread(activeThread, chat), [activeThread, chat])
  const webId = session.info.webId ?? null
  const contactUri = getPrimaryParticipantUri(chat, webId)
  const { data: contact } = useEntity(contactResource, contactUri)
  const agentUri = contact && isAgentContact(contact) ? contact.about : null
  const { data: agent } = useEntity(agentResource, agentUri)
  const { providers: configuredProviders } = useModelServices()
  const isSecretary = isLinxDefaultSecretaryChat(chat)
  const stagedSecretaryAgent = isSecretary ? agentCollection.get(LINX_DEFAULT_SECRETARY.agentId) : null
  const resolvedAgent = agent ?? stagedSecretaryAgent ?? null
  const agentId = typeof resolvedAgent?.id === 'string' && resolvedAgent.id ? resolvedAgent.id : isSecretary ? LINX_DEFAULT_SECRETARY.agentId : null
  const podBaseUrl = db ? resolveCurrentPodBaseUrl(db) : null
  const agentResourceUri = useMemo(() => {
    if (agentUri) return agentUri
    if (!db || !agentId) return null
    try {
      return db.resolveRowIri(agentResource as never, { id: agentId } as never)
    } catch {
      return null
    }
  }, [agentId, agentUri, db])
  const participants = Array.isArray(chat?.participants) ? chat.participants.length : 0
  const isGroup = participants > 2
  const isAssistant = !isGroup && Boolean(resolvedAgent || isSecretary)
  const modelLabel = useMemo(() => {
    if (isHostHarness) return resolveHostHarnessModelLabel(activeThread?.metadata)
    if (!isAssistant) return null
    const providerId = normalizeAIConfigProviderId(typeof resolvedAgent?.provider === 'string' ? resolvedAgent.provider : '') || LINX_PLATFORM_PROVIDER_ID
    const modelId = normalizeChatModelId(normalizeAIConfigResourceId(typeof resolvedAgent?.model === 'string' ? resolvedAgent.model : '') || DEFAULT_LINX_PLATFORM_MODEL_ID)
    const configuredModel = configuredProviders[providerId]?.models.find((item) => normalizeChatModelId(item.id) === modelId)
    if (configuredModel?.name) return configuredModel.name
    const providerInfo = getAgentProviderInfo(providerId)
    const builtinModels = providerInfo && 'models' in providerInfo && Array.isArray(providerInfo.models)
      ? providerInfo.models
      : []
    const builtinModel = builtinModels.find((item) => normalizeChatModelId(item.id) === modelId)
    if (builtinModel?.displayName) return builtinModel.displayName
    return modelId
  }, [activeThread?.metadata, configuredProviders, isAssistant, isHostHarness, resolvedAgent?.model, resolvedAgent?.provider])

  return useMemo<ConversationIdentity>(() => {
    const rememberedUrl = agentId && podBaseUrl
      ? new URL(`${buildAgentHomePath(agentId).replace(/^\/+/u, '').replace(/\/?$/u, '/')}remembered.ttl`, `${podBaseUrl.replace(/\/+$/u, '')}/`).toString()
      : null
    return {
      chatId: input.chatId,
      threadId: input.threadId,
      threadUri: input.threadUri,
      agentId,
      agentUri: agentResourceUri,
      agentName: displayAssistantName((typeof resolvedAgent?.name === 'string' && resolvedAgent.name) || chat?.title),
      contactId: typeof contact?.id === 'string' && contact.id ? contact.id : isSecretary ? LINX_DEFAULT_SECRETARY.contactId : null,
      isSecretary,
      isGroup,
      isHostHarness,
      podBaseUrl,
      rememberedUrl,
      selfName: webId ? displayNameOf(webId) : '我',
      modelLabel,
    }
  }, [agentId, agentResourceUri, chat?.title, contact?.id, input.chatId, input.threadId, input.threadUri, isGroup, isHostHarness, isSecretary, modelLabel, podBaseUrl, resolvedAgent?.name, webId])
}

export { displayNameOf }

export function ConversationProvider({ value, children }: { value: ConversationIdentity; children: ReactNode }) {
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>
}
