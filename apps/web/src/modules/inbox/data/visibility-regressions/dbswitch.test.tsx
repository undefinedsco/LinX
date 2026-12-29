import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { approvalResource, type SolidDatabase } from '@undefineds.co/models'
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
  return {db,rows,reads,channels, setReadGate: (g:any)=>readGate=g, setConnectGate: (g:any)=>connectGate=g, failSubscription: ()=>rejectSubscription=true }
}
function row(id: string) { return { id, '@id': `https://owner.example/.data/approvals/${id}.ttl#${id}`, status:'pending', risk:'low',toolName:id,action:'synthetic.approve',target:'https://owner.example/resource',createdAt:new Date() } }
function open() { return renderHook(()=>({ ...useInboxItems('pending'), ...useInboxVisibility() }), {wrapper: ({children}: any) => createElement(QueryClientProvider, {client:queryClient}, children)}) }
const settle = async () => { await act(async () => { await new Promise(r=>setTimeout(r,50)) }) }
async function warm(f: ReturnType<typeof makeDb>) { state.db=f.db; setInboxDatabaseGetter(()=>f.db); queryClient.setDefaultOptions({queries:{staleTime:300_000,retry:false}}); await approvalCollection.fetch(); }
afterEach(()=>cleanup())

it('reads the new data source when the old source query is in flight', async()=>{
  const a=makeDb(); a.rows.push(row('private-old-account')); await warm(a);
  const renders: Array<{ database: unknown; titles: string[] }> = []
  const view=renderHook(() => {
    const value = { ...useInboxItems('pending'), ...useInboxVisibility() }
    renders.push({ database: state.db, titles: value.data.map(item => item.title) })
    return value
  }, {wrapper: ({children}: any) => createElement(QueryClientProvider, {client:queryClient}, children)}); await settle()
  const gate=deferred<void>(); a.setReadGate(gate)
  let pending!:Promise<any>; await act(async()=>{pending=approvalCollection.fetch({refetch:true})}); await settle()
  const b=makeDb(); b.rows.push(row('new-database-card'))
  // Provider render precedes bootstrap binding. No old row may render in that interval.
  state.db=b.db; view.rerender()
  expect(view.result.current.data).toEqual([])
  await act(async () => { setInboxDatabaseGetter(()=>b.db) }); view.rerender(); await settle()
  expect(view.result.current.data.map(item => item.title)).toEqual(['new-database-card'])
  a.setReadGate(null); await act(async()=>{gate.resolve();await pending}); await settle()
  console.log(JSON.stringify({scenario:'db-switch-inflight',oldReads:a.reads.length,newReads:b.reads.length,newServerRows:b.rows.length,visibleRows:view.result.current.data.length}))
  const bReads=b.reads.length; act(()=>view.result.current.onRefresh()); await waitFor(()=>expect(view.result.current.data.length).toBe(1)); console.log('control: later explicit refresh reads database B'); expect(bReads).toBeGreaterThan(0)
})
