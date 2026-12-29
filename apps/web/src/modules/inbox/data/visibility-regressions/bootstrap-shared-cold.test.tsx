import { createElement, useEffect } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { approvalResource, type SolidDatabase } from '@undefineds.co/models'
const state = vi.hoisted(() => ({ db: null as unknown, webId: 'https://owner.example/profile#me' }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: state.db }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session: { info: { isLoggedIn: true, webId: state.webId } } }) }))
import { queryClient } from '@/providers/query-provider'
import { approvalCollection, setInboxDatabaseGetter, initializeInboxCollections, inboxOps, useInboxItems } from '@/modules/inbox/data/collections'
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
  return {db,rows,reads,channels, setReadGate: (g:any)=>readGate=g, setConnectGate: (g:any)=>connectGate=g, failSubscription: ()=>rejectSubscription=true }
}
function row(id: string) { return { id, '@id': `https://owner.example/.data/approvals/${id}.ttl#${id}`, status:'pending', risk:'low',toolName:id,action:'synthetic.approve',target:'https://owner.example/resource',createdAt:new Date() } }
function open() { return renderHook(()=>({ ...useInboxItems('pending'), ...useInboxVisibility() }), {wrapper: ({children}: any) => createElement(QueryClientProvider, {client:queryClient}, children)}) }
const settle = async () => { await act(async () => { await new Promise(r=>setTimeout(r,50)) }) }
async function warm(f: ReturnType<typeof makeDb>) { state.db=f.db; setInboxDatabaseGetter(()=>f.db); queryClient.setDefaultOptions({queries:{staleTime:300_000,retry:false}}); await approvalCollection.fetch(); }
afterEach(()=>cleanup())


it('preserves actionable channels when the real inbox bootstrap acquires after child mount', async()=>{
  const f=makeDb(); f.rows.push(row('cold-bound'))
  state.db=f.db; setInboxDatabaseGetter(()=>null)
  function Binding({children}:any) { useEffect(()=>{initializeInboxCollections(f.db);const subscription=inboxOps.subscribeToPod();return()=>{void subscription.then(release=>release())}},[]); return createElement(QueryClientProvider,{client:queryClient},children) }
  const view=renderHook(()=>({...useInboxItems('pending'),...useInboxVisibility()}),{wrapper:Binding})
  await waitFor(()=>expect(view.result.current.data.length).toBe(1))
  expect(f.reads.length).toBeGreaterThan(0);await settle();console.log(JSON.stringify({scenario:'cold-parent-real-inbox-bootstrap',physicalSubscribes:vi.mocked(f.db.subscribe).mock.calls.length,channels:f.channels.size,liveUnavailable:view.result.current.liveUnavailable}));expect(f.channels.has(approvalResource)).toBe(true)
  expect(f.channels.size).toBe(5)
  expect(vi.mocked(f.db.subscribe)).toHaveBeenCalledTimes(5)
  const later=row('bootstrap-live');f.rows.push(later)
  await act(async()=>{await f.channels.get(approvalResource).onCreate({object:later['@id']})})
  await waitFor(()=>expect(view.result.current.data.some(item=>item.id==='approval:bootstrap-live')).toBe(true))
  view.unmount();await settle();expect(f.channels.size).toBe(0)
})
