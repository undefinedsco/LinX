import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { approvalResource, auditResource, type SolidDatabase } from '@undefineds.co/models'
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


it('does not block approval catch-up on an unrelated audit read that has not settled', async()=>{
  const f=makeDb();await warm(f)
  const auditGate=deferred<void>();const original=f.db.select.bind(f.db)
  vi.spyOn(f.db,'select').mockImplementation((...args:any[])=>({from:(resource:any)=>{
    if(resource!==auditResource)return original(...args).from(resource)
    const q:any={orderBy:()=>q,limit:()=>q,execute:async()=>{await auditGate.promise;return []}};return q
  }}) as any)
  f.rows.push(row('approval-while-audit-stalled'));const view=open();await settle()
  const visibleBefore=view.result.current.data.length
  console.log(JSON.stringify({scenario:'unrelated-audit-stall',approvalReads:f.reads.length,serverRows:f.rows.length,visibleBeforeAuditSettled:visibleBefore,approvalFetchStatus:queryClient.getQueryState(['inbox','approvals'])?.fetchStatus,auditFetchStatus:queryClient.getQueryState(['inbox','audit'])?.fetchStatus}))
  f.rows.push(row('manual-while-audit-stalled'));act(()=>view.result.current.onRefresh());await settle()
  expect(view.result.current.data).toHaveLength(2)
  await act(async()=>auditGate.resolve());await waitFor(()=>expect(view.result.current.data.length).toBe(2))
  expect(visibleBefore).toBe(1)
})
