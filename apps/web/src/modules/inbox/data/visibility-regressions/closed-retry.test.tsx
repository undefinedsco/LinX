import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { approvalResource, inputRequestResource, type SolidDatabase } from '@undefineds.co/models'
const state = vi.hoisted(() => ({ db: null as unknown, webId: 'https://owner.example/profile#me' }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: state.db }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session: { info: { isLoggedIn: true, webId: state.webId } } }) }))
import { queryClient } from '@/providers/query-provider'
import { approvalCollection, setInboxDatabaseGetter, useInboxItems } from '@/modules/inbox/data/collections'
import { useInboxVisibility } from '@/modules/inbox/data/use-inbox-visibility'
function deferred<T>() { let resolve!: (v:T)=>void; const promise = new Promise<T>(r=>resolve=r); return {promise,resolve} }
function makeDb() {
  const rows: any[] = []; const reads: any[][] = []; const channels = new Map<unknown,any>()
  let readGate: ReturnType<typeof deferred<void>> | null = null
  let connectGate: ReturnType<typeof deferred<void>> | null = null
  let rejectSubscription = false
  const db = {
    select: () => ({ from: (resource: unknown) => { const q = { orderBy: () => q, limit: () => q,
      execute: async () => { if(resource !== approvalResource) return []; const snapshot = [...rows]; reads.push(snapshot); if(readGate) await readGate.promise; return snapshot }
    }; return q } }),
    subscribe: vi.fn(async (resource: unknown, callbacks: any) => { if(rejectSubscription) throw Error('synthetic subscription failure'); if(connectGate) await connectGate.promise; channels.set(resource, callbacks); return {unsubscribe: () => channels.delete(resource)} }),
    findByIri: async (_: unknown, iri: string) => rows.find(r=>r['@id']===iri) ?? null,
  } as unknown as SolidDatabase
  return {db,rows,reads,channels, setReadGate: (g:any)=>readGate=g, setConnectGate: (g:any)=>connectGate=g, failSubscription: ()=>rejectSubscription=true, recoverSubscription: ()=>rejectSubscription=false }
}
function row(id: string) { return { id, '@id': `https://owner.example/.data/approvals/${id}.ttl#${id}`, status:'pending', risk:'low',toolName:id,action:'synthetic.approve',target:'https://owner.example/resource',createdAt:new Date() } }
function open() { return renderHook(()=>({ ...useInboxItems('pending'), ...useInboxVisibility() }), {wrapper: ({children}: any) => createElement(QueryClientProvider, {client:queryClient}, children)}) }
const settle = async () => { await act(async () => { await new Promise(r=>setTimeout(r,50)) }) }
async function warm(f: ReturnType<typeof makeDb>) { state.db=f.db; setInboxDatabaseGetter(()=>f.db); queryClient.setDefaultOptions({queries:{staleTime:300_000,retry:false}}); await approvalCollection.fetch(); }
afterEach(()=>cleanup())


it('does not treat an old successful handshake as recovery after the channel closes', async()=>{
  const f=makeDb();await warm(f);const view=open();await settle()
  const before=vi.mocked(f.db.subscribe).mock.calls.length
  const old=f.channels.get(approvalResource)
  await act(async()=>{old.onClose();f.channels.delete(approvalResource)});await settle()
  expect(view.result.current.liveUnavailable).toBe(true)
  act(()=>view.result.current.onRefresh());await settle()
  console.log(JSON.stringify({scenario:'closed-channel-retry',physicalSubscribesBefore:before,physicalSubscribesAfter:vi.mocked(f.db.subscribe).mock.calls.length,channels:f.channels.size,liveUnavailable:view.result.current.liveUnavailable}))
  expect(f.channels.has(approvalResource)).toBe(true)
  expect(view.result.current.liveUnavailable).toBe(false)
  expect(vi.mocked(f.db.subscribe).mock.calls.length).toBe(before+1)
  expect(vi.mocked(f.db.subscribe).mock.calls.filter(([resource])=>resource===inputRequestResource)).toHaveLength(1)
  await act(async()=>old.onClose())
  expect(view.result.current.liveUnavailable).toBe(false)
  const later=row('after-close-retry');f.rows.push(later)
  await act(async()=>f.channels.get(approvalResource).onCreate({object:later['@id']}))
  await waitFor(()=>expect(view.result.current.data.some(item=>item.title==='after-close-retry')).toBe(true))
})
