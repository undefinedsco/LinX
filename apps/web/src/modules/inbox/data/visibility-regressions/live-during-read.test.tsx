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


it('retains a delivered live card when a pre-event query response finishes later', async()=>{
  const f=makeDb();await warm(f);const view=open();await settle()
  const gate=deferred<void>();f.setReadGate(gate)
  act(()=>view.result.current.onRefresh());await settle()
  const later=row('delivered-during-read');f.rows.push(later)
  await act(async()=>{await f.channels.get(approvalResource).onCreate({object:later['@id']})})
  await waitFor(()=>expect(view.result.current.data.some(item=>item.id.includes('delivered-during-read'))).toBe(true))
  const before=f.reads.length;f.setReadGate(null);await act(async()=>gate.resolve());await settle()
  console.log(JSON.stringify({scenario:'live-event-during-read',serverRows:f.rows.length,visibleAfterOldRead:view.result.current.data.length,readsBeforeFinish:before,readsAfterFinish:f.reads.length}))
  expect(view.result.current.data.some(item=>item.id.includes('delivered-during-read'))).toBe(true)
  expect(f.reads.length).toBe(before)

  // Two successive updates delivered during one old snapshot retain the latest.
  const updates=deferred<void>();f.setReadGate(updates)
  act(()=>view.result.current.onRefresh());await settle()
  for (const title of ['updated-once', 'updated-twice']) {
    f.rows[0]={...f.rows[0],toolName:title}
    await act(async()=>{await f.channels.get(approvalResource).onUpdate({object:later['@id']})})
  }
  await waitFor(()=>expect(view.result.current.data[0]?.title).toBe('updated-twice'))
  const afterUpdates=f.reads.length;f.setReadGate(null)
  await act(async()=>updates.resolve());await settle()
  expect(view.result.current.data[0]?.title).toBe('updated-twice')
  expect(f.reads.length).toBe(afterUpdates)

  // A later full read is authoritative: the completed journal cannot replay.
  f.rows[0]={...f.rows[0],toolName:'newer-full-read'}
  act(()=>view.result.current.onRefresh());await settle()
  expect(view.result.current.data[0]?.title).toBe('newer-full-read')

  const deletes=deferred<void>();f.setReadGate(deletes)
  act(()=>view.result.current.onRefresh());await settle()
  f.rows.splice(0)
  await act(async()=>{await f.channels.get(approvalResource).onDelete({object:later['@id']})})
  await waitFor(()=>expect(view.result.current.data).toHaveLength(0))
  const afterDelete=f.reads.length;f.setReadGate(null)
  await act(async()=>deletes.resolve());await settle()
  expect(view.result.current.data).toHaveLength(0)
  expect(f.reads.length).toBe(afterDelete)
  view.unmount();await settle();expect(f.channels.size).toBe(0)
})
