import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClientProvider } from '@tanstack/react-query'
import { approvalResource, type SolidDatabase } from '@undefineds.co/models'

const state = vi.hoisted(() => ({ db: null as unknown, webId: 'https://owner.example/profile#me' }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: state.db, status: 'ready' }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session: { info: { isLoggedIn: true, webId: state.webId } } }) }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/modules/chat/components/MatrixInvitationList', () => ({ MatrixInvitationList: () => null }))
vi.mock('../app/auto-judge-sweep', () => ({ useInboxAutoJudgeSweep: () => undefined }))
vi.mock('./auto-judge', () => ({ useAutoJudgeActions: () => ({ takeOver: { mutate: vi.fn() } }) }))

import { queryClient } from '@/providers/query-provider'
import { approvalCollection, setInboxDatabaseGetter } from './collections'
import { useInboxStore } from '../app/store'
import { InboxListPane } from '../features/list/InboxListPane'

const rows: Record<string, unknown>[] = []
const reads = vi.fn()
const channels = new Map<unknown, { onCreate: (activity: unknown) => Promise<void> }>()
let fail = false
const unsubscribe = vi.fn()
const db = {
  select: () => ({ from: (resource: unknown) => {
    const query = {
      orderBy: () => query, limit: () => query,
      execute: async () => {
        reads(resource)
        if (fail && resource === approvalResource) throw new Error('synthetic unavailable')
        return resource === approvalResource ? [...rows] : []
      },
    }
    return query
  } }),
  subscribe: vi.fn(async (resource: unknown, callbacks: any) => {
    channels.set(resource, callbacks)
    return { unsubscribe: () => { channels.delete(resource); unsubscribe(resource) } }
  }),
  findByIri: async (_: unknown, iri: string) => rows.find(row => row['@id'] === iri) ?? null,
} as unknown as SolidDatabase

function row(id: string) {
  return { id, '@id': `https://owner.example/.data/approvals/${id}.ttl#${id}`,
    status: 'pending', risk: 'low', toolName: id, action: 'synthetic.approve',
    target: 'https://owner.example/resource', createdAt: new Date() }
}
function openInbox() {
  return render(<QueryClientProvider client={queryClient}><InboxListPane compact /></QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('fresh-reads on inbox entry, subscribes to later approvals, catches up on foreground, and exposes retryable query failures', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  queryClient.setDefaultOptions({ queries: { staleTime: 300_000, retry: false } })
  state.db = db
  setInboxDatabaseGetter(() => db)
  useInboxStore.setState({ filter: 'pending', selectedItemId: null })
  rows.push(row('cold-inbox'))
  const cold = openInbox()
  await waitFor(() => expect(screen.getByText('cold-inbox')).toBeInTheDocument())
  cold.unmount()
  await waitFor(() => expect(channels.size).toBe(0))
  rows.length = 0
  await approvalCollection.fetch({ refetch: true })
  vi.mocked(db.subscribe).mockClear()
  // A fresh empty cache already read by the rail on chat. Navigation must not trust its staleTime.
  await approvalCollection.fetch()
  rows.push(row('arrived-from-chat'))
  const initialReads = reads.mock.calls.length
  expect(db.subscribe).not.toHaveBeenCalled()
  expect(reads).toHaveBeenCalledTimes(initialReads)
  const view = openInbox()
  await waitFor(() => expect(screen.getByText('arrived-from-chat')).toBeInTheDocument())
  await waitFor(() => expect(channels.has(approvalResource)).toBe(true))
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url')
  const signInContext = { type: 'agent-sign-in', url: 'https://auth.openai.com/codex/device', publicKey }
  const later = { ...row('arrived-while-open'), risk: 'high', action: 'urn:xpod:acp:sign-in:codex',
    assignedTo: state.webId, session: 'https://owner.example/session', toolCallId: 'synthetic-current-protocol-request',
    expiresAt: new Date(Date.now() + 600_000),
    context: JSON.stringify({ ...signInContext, expiresAt: Date.now() + 600_000 }) }
  rows.push(later)
  await act(async () => { await channels.get(approvalResource)!.onCreate({ object: later['@id'] }) })
  await waitFor(() => expect(screen.getByText('重新登录 Codex')).toBeInTheDocument())
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  const beforeHidden = reads.mock.calls.length
  fireEvent(document, new Event('visibilitychange'))
  expect(reads).toHaveBeenCalledTimes(beforeHidden)
  rows.push(row('arrived-in-background'))
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  fireEvent(document, new Event('visibilitychange'))
  await waitFor(() => expect(screen.getByText('arrived-in-background')).toBeInTheDocument())
  fail = true
  fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByRole('menuitem', { name: '刷新收件箱' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('收件箱读取失败'))
  expect(screen.queryByText('没有要决定的事')).not.toBeInTheDocument()
  expect(screen.getByText('arrived-from-chat')).toBeInTheDocument()
  fail = false
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  // Account changes replace the database. Do not expose cached old-account
  // rows even during the render-before-bootstrap-binding interval.
  const otherDb = {
    ...db,
    select: () => ({ from: () => {
      const query = { orderBy: () => query, limit: () => query, execute: async () => [] }
      return query
    } }),
    subscribe: async () => ({ unsubscribe: () => undefined }),
  } as unknown as SolidDatabase
  state.webId = 'https://other.example/profile#me'
  state.db = otherDb
  view.rerender(<QueryClientProvider client={queryClient}><InboxListPane compact /></QueryClientProvider>)
  expect(screen.queryByText('重新登录 Codex')).not.toBeInTheDocument()
  await act(async () => { setInboxDatabaseGetter(() => otherDb) })
  view.rerender(<QueryClientProvider client={queryClient}><InboxListPane compact /></QueryClientProvider>)
  await waitFor(() => expect(screen.getByText('没有要决定的事')).toBeInTheDocument())
  state.webId = 'https://owner.example/profile#me'
  state.db = db
  await act(async () => { setInboxDatabaseGetter(() => db) })
  view.rerender(<QueryClientProvider client={queryClient}><InboxListPane compact /></QueryClientProvider>)
  await waitFor(() => expect(screen.getByText('重新登录 Codex')).toBeInTheDocument())
  const expiredAt = Date.now() - 60_000
  rows[rows.indexOf(later)] = { ...later, expiresAt: new Date(expiredAt),
    context: JSON.stringify({ ...signInContext, expiresAt: expiredAt }) }
  await act(async () => { await channels.get(approvalResource)!.onCreate({ object: later['@id'] }) })
  await waitFor(() => expect(screen.queryByText('重新登录 Codex')).not.toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: '已处理' }))
  expect(screen.getByText('重新登录 Codex')).toBeInTheDocument()
  expect(screen.getByText('已过期')).toBeInTheDocument()
  act(() => useInboxStore.setState({ filter: 'pending' }))
  rows.length = 0
  fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByRole('menuitem', { name: '刷新收件箱' }))
  await waitFor(() => expect(screen.getByText('没有要决定的事')).toBeInTheDocument())
  fail = true
  fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByRole('menuitem', { name: '刷新收件箱' }))
  await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
  expect(screen.queryByText('没有要决定的事')).not.toBeInTheDocument()
  fail = false
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.getByText('没有要决定的事')).toBeInTheDocument())
  view.unmount()
  await waitFor(() => expect(channels.size).toBe(0))
  const finalReads = reads.mock.calls.length
  fireEvent(document, new Event('visibilitychange'))
  expect(reads).toHaveBeenCalledTimes(finalReads)
  let disconnected: ReturnType<typeof openInbox> | undefined
  try {
    vi.useFakeTimers()
    vi.mocked(db.subscribe).mockRejectedValue(new Error('synthetic unavailable transport'))
    disconnected = openInbox()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('没有要决定的事')).toBeInTheDocument()
    // Without live updates the open inbox reads again by itself, so there is nothing to ask of the person.
    rows.push(row('found-without-live-updates'))
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('found-without-live-updates')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  } finally {
    disconnected?.unmount()
    vi.useRealTimers()
  }
}, 15_000)
