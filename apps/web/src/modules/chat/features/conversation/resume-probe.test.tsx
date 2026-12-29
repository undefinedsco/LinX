import { createHostHarnessConversation } from './host-harness-conversation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'

const toastMock = vi.fn()
const runRequests: StreamingReq[] = []
const nextStreamEvents: () => ThreadStreamEvent[] = () => []

vi.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}))

vi.mock('@/lib/data/current-pod-base', () => ({
  resolveCurrentPodBaseUrl: () => 'https://alice.example/',
}))

vi.mock('../../collections', () => ({
  useThreadList: () => ({ data: [] }),
  useChatMessageRows: () => [],
  LINX_DEFAULT_SECRETARY: { chatId: 'linx-chat' },
}))

vi.mock('../../store', () => ({
  useChatStore: (select: (state: Record<string, unknown>) => unknown) => select({
    messageAnchorId: null,
    clearMessageAnchor: () => undefined,
    requestExecutionConditions: () => undefined,
  }),
}))

const rollover = { chatRows: [], prepareSendThread: async () => null }
const useSendThreadRolloverMock = vi.fn(() => rollover)
vi.mock('./useSendThreadRollover', () => ({
  useSendThreadRollover: (...args: unknown[]) => useSendThreadRolloverMock(...(args as [])),
}))

const probeChatConnectivityMock = vi.fn(async () => true)
vi.mock('../../domain/chat-connectivity', () => ({
  probeChatConnectivity: (...args: unknown[]) => probeChatConnectivityMock(...(args as [])),
}))

vi.mock('./ConversationContext', () => ({
  ConversationProvider: ({ children }: { children: unknown }) => children,
  useResolveConversationIdentity: () => ({
    chatId: 'chat-1',
    threadId: 'thread-1',
    threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
    agentId: null,
    agentUri: null,
    agentName: 'LinX 助手',
    selfName: 'Alice',
    contactId: null,
    isSecretary: false,
    isGroup: false,
    podBaseUrl: 'https://alice.example/',
    rememberedUrl: null,
  }),
  useOptionalConversationIdentity: () => ({
    chatId: 'chat-1',
    threadId: 'thread-1',
    threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
    agentId: null,
    agentUri: null,
    agentName: 'LinX 助手',
    selfName: 'Alice',
    contactId: null,
    isSecretary: false,
    isGroup: false,
    podBaseUrl: 'https://alice.example/',
    rememberedUrl: null,
  }),
}))

vi.mock('./ConversationDialogs', () => ({
  ConversationDialogs: () => null,
}))

vi.mock('./cards/TailDecisions', () => ({
  TailDecisions: () => null,
}))

vi.mock('./ui/speaker', () => ({
  useSpeakerName: () => null,
}))

vi.mock('./ui/MessageToolbar', () => ({
  MessageToolbar: ({ role }: { role: string }) => <div data-testid={`message-toolbar-${role}`} />,
}))

vi.mock('./ui/MessageActions', () => ({
  MessageActionsBoundary: ({ children }: { children: unknown }) => children,
}))

const readChatHistoryCacheMock = vi.fn(() => null)
const writeChatHistoryCacheMock = vi.fn(() => undefined)
vi.mock('./chat-history-cache', () => ({
  readChatHistoryCache: (...args: unknown[]) => readChatHistoryCacheMock(...(args as [])),
  writeChatHistoryCache: (...args: unknown[]) => writeChatHistoryCacheMock(...(args as [])),
}))

const backendLoadSpy = vi.fn(async (_threadId: string, _chatId?: string) => ({
  thread: { id: 'thread-1', status: { type: 'active' as const }, created_at: 0, updated_at: 0 },
  threadUri: 'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
  items: [],
}))
const conversationBackend = {
  load: (threadId: string, chatId?: string) => backendLoadSpy(threadId, chatId),
  resolveItemUri: (id: string) => `https://alice.example/${id}`,
  uploadAttachment: async (file: { name: string; mimeType: string }) => ({
    id: 'att-1',
    type: 'file' as const,
    name: file.name,
    mime_type: file.mimeType,
  }),
  async *run(request: StreamingReq) {
    runRequests.push(request)
    for (const event of nextStreamEvents()) yield event
  },
}

const localRuntimeMock = {
  db: {},
  localFetch: { conversation: conversationBackend, refreshThreadItems: vi.fn(async () => undefined) },
  conversation: conversationBackend,
  isSharedRoom: false,
  authFetch: vi.fn(),
  threadAttachments: [],
  setThreadAttachments: vi.fn(),
  threadItems: [],
  isGenerating: false,
  reconnectStatus: 'idle' as const,
  setReconnectStatus: vi.fn(),
  serviceAccessRequired: false,
  serviceAccessError: null,
  isGrantingServiceAccess: false,
  grantServiceAccess: vi.fn(),
  matrixAuthorizationRequired: false,
  matrixAuthorizationError: null,
  matrixNativeGrantRequired: false,
  matrixAccountOrigin: null,
  importMatrixAccess: vi.fn(),
  dismissMatrixNativeGrant: vi.fn(),
  isAuthorizingMatrix: false,
  authorizeMatrixAccess: vi.fn(),
  interrupt: vi.fn(),
}

vi.mock('./useLocalChatRuntime', () => ({
  useLocalChatRuntime: () => localRuntimeMock,
}))

import { ConversationSurface } from './ConversationSurface'

const fakeSession = {
  info: { webId: 'https://alice.example/profile/card#me', isLoggedIn: true, sessionId: 's1' },
  fetch: vi.fn(),
} as unknown as Session


const REPLY = 'SYNTHETIC_RESUMED_REPLY_26'
const syntheticItems: ThreadItem[] = [
  {id:'persisted-user',thread_id:'thread-1',type:'user_message',content:[{type:'input_text',text:'SYNTHETIC_REQUEST_26'}],created_at:1},
  {id:'persisted-assistant',thread_id:'thread-1',type:'assistant_message',status:'completed',content:[{type:'output_text',text:REPLY}],created_at:2},
]
function visible(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', {configurable:true,value:state})
  document.dispatchEvent(new Event('visibilitychange'))
}
function jsonResponse(body: unknown, status=200) {
  return new Response(JSON.stringify(body), {status,headers:{'Content-Type':'application/json'}})
}
function postCount(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([,init]) => init?.method === 'POST').length
}

async function setupInterruptedAcceptedRun(options: {
  returnVisible?: boolean
  secondPost?: Promise<Response>
  staleReads?: number
  failingReads?: number
  runningPolls?: number
  pollIntervalMs?: number
} = {}) {
  let persisted = false
  let historyItems = syntheticItems
  let posts = 0
  let staleReads = options.staleReads ?? 0
  let failingReads = options.failingReads ?? 0
  let rejectGet!: (error: Error) => void
  let gets = 0
  const poll = new Promise<Response>((_resolve,reject) => {rejectGet=reject})
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts += 1
      if (posts === 2 && options.secondPost) return options.secondPost
      return jsonResponse({status:'queued',jobId:'synthetic-job-26',pollPath:'/api/host-sessions/jobs/synthetic-job-26'},202)
    }
    if (init?.method === 'GET') {
      gets += 1
      if (gets === 1) return poll
      if (gets <= 1 + (options.runningPolls ?? 0)) return jsonResponse({job:{status:'running'}})
      return jsonResponse({job:{status:'completed',result:{replyText:REPLY,assistantMessageIri:'https://alice.example/.data/chat/chat-1/messages.ttl#persisted-assistant'}}})
    }
    throw new Error('Unexpected synthetic request method')
  })
  backendLoadSpy.mockImplementation(async () => {
    if (persisted && failingReads-- > 0) throw new Error('SYNTHETIC_READ_FAILURE')
    const items = persisted && staleReads-- <= 0 ? historyItems : []
    return {
      thread:{id:'thread-1',status:{type:'active' as const},created_at:0,updated_at:0},
      threadUri:'https://alice.example/.data/chat/chat-1/index.ttl#thread-1',
      items:items.map(item => ({item,uri:`https://alice.example/.data/chat/chat-1/messages.ttl#${item.id}`})),
    }
  })
  const session = {...fakeSession,fetch:fetchMock} as unknown as Session
  localRuntimeMock.conversation=createHostHarnessConversation({
    baseConversation:conversationBackend,session,threadId:'thread-1',podBaseUrl:'https://alice.example/',
    gatewayOrigin:'https://gateway.example',pollIntervalMs:options.pollIntervalMs ?? 20,pollTimeoutMs:180_000,
  }) as typeof conversationBackend
  const props={session,selectedThreadId:'thread-1',selectedChatId:'chat-1',mergeChatThreads:false,
    pendingComposerDraft:null,onComposerDraftApplied:()=>undefined,sendDisabled:false}
  const rendered=render(<ConversationSurface {...props}/>)
  await waitFor(()=>expect(backendLoadSpy).toHaveBeenCalledTimes(1))
  fireEvent.change(screen.getByLabelText('消息'),{target:{value:'SYNTHETIC_REQUEST_26'}})
  fireEvent.click(screen.getByLabelText('发送'))
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2))
  await act(async()=>{
    visible('hidden')
    persisted=true
    rejectGet(new TypeError('SYNTHETIC_POLL_DISCONNECT'))
  })
  await screen.findByText('SYNTHETIC_POLL_DISCONNECT')
  expect(navigator.onLine).toBe(true)
  expect(postCount(fetchMock)).toBe(1)
  expect(backendLoadSpy).toHaveBeenCalledTimes(1)
  expect(screen.queryByText(REPLY)).toBeNull()
  if (options.returnVisible !== false) await act(async()=>{visible('visible')})
  return {fetchMock,rendered,props,setHistory:(items:ThreadItem[])=>{historyItems=items}}
}

describe('accepted host resume, transient GET failure, visible while online',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    Object.defineProperty(navigator,'onLine',{configurable:true,value:true})
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'})
    globalThis.ResizeObserver ??= class {observe(){} unobserve(){} disconnect(){}} as never
    Element.prototype.scrollIntoView ??= ()=>undefined
    Element.prototype.scrollTo ??= (()=>undefined) as never
  })
  afterEach(()=>{cleanup();vi.useRealTimers()})

  it('foreground return should display persisted reply without a second POST',async()=>{
    const {fetchMock}=await setupInterruptedAcceptedRun()
    // Counters precede the desired-state assertion so its failure cannot hide a resend.
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50))})
    expect(postCount(fetchMock)).toBe(1)
    expect(fetchMock.mock.calls.every(([,init])=>init?.method==='POST'||init?.method==='GET')).toBe(true)
    expect(screen.queryByText(REPLY)).not.toBeNull()
  })

  it('repeated visible and online events leave one persisted turn and keep the draft',async()=>{
    const {fetchMock}=await setupInterruptedAcceptedRun({returnVisible:false})
    fireEvent.change(screen.getByLabelText('消息'),{target:{value:'SYNTHETIC_UNSENT_DRAFT'}})
    await act(async()=>{visible('visible');visible('visible');window.dispatchEvent(new Event('online'))})
    await screen.findByText(REPLY)
    expect(screen.getAllByText(REPLY)).toHaveLength(1)
    expect(screen.getAllByText('SYNTHETIC_REQUEST_26')).toHaveLength(1)
    expect(screen.getByLabelText('消息')).toHaveValue('SYNTHETIC_UNSENT_DRAFT')
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,60))})
    const requests=fetchMock.mock.calls.length
    await act(async()=>{visible('hidden');visible('visible');visible('visible')})
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50))})
    expect(fetchMock).toHaveBeenCalledTimes(requests)
    expect(postCount(fetchMock)).toBe(1)
  })

  it('waits for the late original job while remaining in the foreground',async()=>{
    const {fetchMock}=await setupInterruptedAcceptedRun({runningPolls:2})
    await screen.findByText(REPLY)
    expect(fetchMock.mock.calls.filter(([,init])=>init?.method==='GET')).toHaveLength(4)
    expect(screen.getAllByText(REPLY)).toHaveLength(1)
    expect(postCount(fetchMock)).toBe(1)
  })

  it.each(['stale','failure'] as const)('keeps the draft and cache through a %s recovery read and then imports the receipt',async(mode)=>{
    const {fetchMock}=await setupInterruptedAcceptedRun({returnVisible:false,pollIntervalMs:200,staleReads:mode==='stale'?1:0,failingReads:mode==='failure'?1:0})
    fireEvent.change(screen.getByLabelText('消息'),{target:{value:'SYNTHETIC_UNSENT_DRAFT'}})
    expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1)
    await act(async()=>{visible('visible')})
    await waitFor(()=>expect(backendLoadSpy).toHaveBeenCalledTimes(2))
    expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('消息')).toHaveValue('SYNTHETIC_UNSENT_DRAFT')
    await screen.findByText(REPLY)
    expect(writeChatHistoryCacheMock).toHaveBeenCalledTimes(2)
    expect(screen.getAllByText(REPLY)).toHaveLength(1)
    expect(postCount(fetchMock)).toBe(1)
  })

  it('waits for a newer interaction to finish before importing the recovered history',async()=>{
    let resolveSecond!: (value:Response)=>void
    const secondPost=new Promise<Response>(resolve=>{resolveSecond=resolve})
    const {fetchMock,setHistory}=await setupInterruptedAcceptedRun({returnVisible:false,secondPost})
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'})
    fireEvent.change(screen.getByLabelText('消息'),{target:{value:'SYNTHETIC_SECOND_REQUEST'}})
    fireEvent.click(screen.getByLabelText('发送'))
    await waitFor(()=>expect(postCount(fetchMock)).toBe(2))
    fireEvent.change(screen.getByLabelText('消息'),{target:{value:'SYNTHETIC_NEXT_DRAFT'}})
    await act(async()=>{visible('visible');await new Promise(resolve=>setTimeout(resolve,60))})
    expect(backendLoadSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByText('SYNTHETIC_SECOND_REQUEST')).toBeInTheDocument()
    setHistory([...syntheticItems,
      {id:'second-user',thread_id:'thread-1',type:'user_message',content:[{type:'input_text',text:'SYNTHETIC_SECOND_REQUEST'}],created_at:3},
      {id:'second-assistant',thread_id:'thread-1',type:'assistant_message',status:'completed',content:[{type:'output_text',text:'SYNTHETIC_SECOND_REPLY'}],created_at:4},
    ])
    await act(async()=>{resolveSecond(jsonResponse({status:'continued',replyText:'SYNTHETIC_SECOND_REPLY'}))})
    await screen.findByText(REPLY)
    expect(screen.getAllByText(REPLY)).toHaveLength(1)
    expect(screen.getAllByText('SYNTHETIC_SECOND_REPLY')).toHaveLength(1)
    expect(screen.getAllByText('SYNTHETIC_SECOND_REQUEST')).toHaveLength(1)
    expect(screen.getByLabelText('消息')).toHaveValue('SYNTHETIC_NEXT_DRAFT')
    expect(postCount(fetchMock)).toBe(2)
  })

  it('unmounting the original view prevents hidden recovery work',async()=>{
    const {fetchMock,rendered}=await setupInterruptedAcceptedRun({returnVisible:false})
    rendered.unmount()
    await act(async()=>{visible('visible');await new Promise(resolve=>setTimeout(resolve,50))})
    expect(backendLoadSpy).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.filter(([,init])=>init?.method==='GET')).toHaveLength(1)
    expect(postCount(fetchMock)).toBe(1)
  })

})
