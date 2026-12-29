import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalChatKitStore, type ThreadItemRefreshOptions } from '../../services/chatkit-local/store'
import { LocalChatKitService } from '../../services/chatkit-local/service'
import { createHostHarnessConversation } from './host-harness-conversation'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'

const root='https://store-probe.example/owner/'
const thread='resume-store-thread'
const threadUri=`${root}.data/chat/chat-1/index.ttl#${thread}`
const replyUri=`${root}.data/chat/chat-1/2026/12/29/messages.ttl#recovered`
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})
const cleanups:Array<()=>void>=[]
function visible(state:'hidden'|'visible') {
  Object.defineProperty(document,'visibilityState',{configurable:true,value:state})
  document.dispatchEvent(new Event('visibilitychange'))
}
function setup(withIri=true) {
  const row=(id:string,content:string)=>({id:`chat/chat-1/2026/12/29/messages.ttl#${id}`,chat:`${root}.data/chat/chat-1/index.ttl#this`,thread:threadUri,
    role:'assistant',content,status:'completed',createdAt:new Date('2026-12-29T00:00:00Z')})
  const old=row('prior','SYNTHETIC_PRIOR_REPLY')
  const incoming=row('recovered','SYNTHETIC_PERSISTED_REPLY')
  let rows=[old]
  const execute=vi.fn(async()=>rows)
  const query={where:vi.fn().mockReturnThis(),orderBy:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),execute}
  const db={getDialect:()=>({getPodUrl:()=>root}),select:vi.fn(()=>({from:vi.fn(()=>query)})),findById:vi.fn().mockResolvedValue(null),
    resolveRowIri:(_table:unknown,value:{id:string})=>`${root}.data/${value.id}`}
  const authFetch=vi.fn()
  const metadata={id:thread,status:{type:'active' as const},created_at:1,updated_at:1,metadata:{chat_id:'chat-1'}}
  const store=new LocalChatKitStore(db as never,`${root}profile/card#me`,authFetch,metadata)
  vi.spyOn(store,'loadThread').mockResolvedValue(metadata)
  const service=new LocalChatKitService({store,db:db as never,webId:`${root}profile/card#me`,authFetch})
  let gets=0
  const sessionFetch=vi.fn(async(_url:RequestInfo|URL,init?:RequestInit)=>{
    if(init?.method==='POST') return response({status:'queued',jobId:'store-job',pollPath:'/api/host-sessions/jobs/store-job'},202)
    if(++gets===1) throw new TypeError('synthetic initial transport failure')
    return response({job:{jobId:'store-job',status:'completed',result:{threadIri:threadUri,...(withIri?{assistantMessageIri:replyUri}:{}),replyText:'do not generate this text'}}})
  })
  const refresh=vi.fn((id:string,options?:ThreadItemRefreshOptions)=>store.refreshThreadItems(id,{},options))
  const api=createHostHarnessConversation({baseConversation:{load:(id)=>service.loadConversation(id),resolveItemUri:(id)=>service.resolveItemUri(id),uploadAttachment:vi.fn(),async *run(){}},
    session:{info:{webId:`${root}profile/card#me`},fetch:sessionFetch} as unknown as Session,threadId:thread,podBaseUrl:root,gatewayOrigin:'https://gateway.example',
    refreshThreadItems:refresh,pollIntervalMs:2_000,pollTimeoutMs:180_000})
  const delivered:Array<Awaited<ReturnType<typeof api.load>>>=[]
  const errors:unknown[]=[]
  cleanups.push(api.subscribe!(()=>{void api.load(thread).then(value=>delivered.push(value),error=>errors.push(error))}))
  return {api,store,service,execute,old,incoming,delivered,errors,refresh,sessionFetch,authFetch,persist:()=>{rows=[old,incoming]}}
}
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(10_000);visible('hidden')})
afterEach(()=>{for(const cleanup of cleanups.splice(0))cleanup();vi.useRealTimers();vi.restoreAllMocks()})

describe('host recovery using real cached store and service',()=>{
  it.each([true,false])('V2 RED: freshens the original complete cache before recovery (IRI=%s)',async(withIri)=>{
    const f=setup(withIri)
    expect((await f.api.load(thread)).items).toHaveLength(1)
    const sent=(async()=>{try {for await(const _event of f.api.run({type:'threads.add_user_message',params:{thread_id:thread,input:{content:[{type:'input_text',text:'synthetic once'}]}}})){} }catch(error){return error}})()
    await vi.advanceTimersByTimeAsync(2_000);expect(await sent).toBeInstanceOf(TypeError)
    f.persist();visible('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.delivered.flatMap(value=>value.items).some(value=>value.uri===replyUri)).toBe(true)
    expect(f.execute.mock.calls.length).toBeGreaterThan(1)
    expect(f.refresh).toHaveBeenCalledWith(thread,expect.objectContaining({readFromPod:true,isCurrent:expect.any(Function)}))
    expect(f.sessionFetch.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1)
    expect(f.authFetch).not.toHaveBeenCalled()
  })
  it('V2 RED: a failed targeted refresh must retain the previous known-good store snapshot',async()=>{
    const f=setup()
    const first=await f.api.load(thread)
    const cache=f.store as unknown as {threadItemsCache:Map<string,ThreadItem[]>;completeThreadItemCaches:Set<string>}
    const previous=[...cache.threadItemsCache.get(thread)!]
    expect(first.items[0]?.uri).toContain('#prior')
    await vi.advanceTimersByTimeAsync(6_000)
    const failure=Object.assign(new Error('HTTP 403 synthetic permission failure'),{status:403})
    f.execute.mockRejectedValue(failure)
    vi.spyOn(console,'error').mockImplementation(()=>undefined)
    await expect(f.store.refreshThreadItems(thread,{},{readFromPod:true})).rejects.toBe(failure)
    expect(cache.threadItemsCache.get(thread)).toEqual(previous)
    expect(cache.completeThreadItemCaches.has(thread)).toBe(true)
  })
  it('retains a local cached version while adding an external receipt',async()=>{
    const f=setup();await f.api.load(thread)
    const cache=f.store as unknown as {threadItemsCache:Map<string,ThreadItem[]>;locallyMutatedThreadIds:Set<string>;upsertCachedThreadItem:(id:string,item:ThreadItem)=>void}
    const before=cache.threadItemsCache.get(thread)![0]
    cache.upsertCachedThreadItem(thread,{...before,content:[{type:'output_text',text:'SYNTHETIC_LOCAL_VERSION'}]} as ThreadItem)
    cache.locallyMutatedThreadIds.add(thread)
    f.persist()
    await f.store.refreshThreadItems(thread,{},{readFromPod:true})
    const history=await f.api.load(thread)
    expect(history.items.find(({uri})=>uri.endsWith('#prior'))?.item).toMatchObject({content:[{text:'SYNTHETIC_LOCAL_VERSION'}]})
    expect(history.items.some(({uri})=>uri===replyUri)).toBe(true)
    expect(cache.locallyMutatedThreadIds.has(thread)).toBe(true)
  })
  it.each(['scope','signal','local-write'] as const)('does not commit a late fresh read after %s changes',async(mode)=>{
    const f=setup();await f.api.load(thread)
    const cache=f.store as unknown as {threadItemsCache:Map<string,ThreadItem[]>;upsertCachedThreadItem:(id:string,item:ThreadItem)=>void}
    const previous=cache.threadItemsCache.get(thread)!
    let resolve!: (value:typeof f.old[])=>void
    f.execute.mockImplementationOnce(()=>new Promise(r=>{resolve=r}))
    let current=true
    const controller=new AbortController()
    vi.spyOn(console,'error').mockImplementation(()=>undefined)
    const fresh=f.store.refreshThreadItems(thread,{},{readFromPod:true,signal:controller.signal,isCurrent:()=>current}).catch(error=>error)
    await vi.advanceTimersByTimeAsync(0)
    if(mode==='scope') current=false
    else if(mode==='signal') controller.abort()
    else cache.upsertCachedThreadItem(thread,{...previous[0],content:[{type:'output_text',text:'SYNTHETIC_LATER_WRITE'}]} as ThreadItem)
    resolve([f.old,f.incoming])
    expect(await fresh).toMatchObject({name:'AbortError'})
    if(mode==='local-write') expect(cache.threadItemsCache.get(thread)![0]).toMatchObject({content:[{text:'SYNTHETIC_LATER_WRITE'}]})
    else expect(cache.threadItemsCache.get(thread)).toBe(previous)
    expect(f.store.resolveItemUri(f.incoming.id)).toBeNull()
  })
  it('a superseded read cannot overwrite the following targeted refresh',async()=>{
    const f=setup();await f.api.load(thread)
    let resolveOld!: (value:typeof f.old[])=>void
    f.execute.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce([f.old,f.incoming])
    let generation=1
    vi.spyOn(console,'error').mockImplementation(()=>undefined)
    const old=f.store.refreshThreadItems(thread,{},{readFromPod:true,isCurrent:()=>generation===1}).catch(error=>error)
    await vi.advanceTimersByTimeAsync(0)
    generation=2
    const newest=f.store.refreshThreadItems(thread,{},{readFromPod:true,isCurrent:()=>generation===2})
    resolveOld([f.old])
    expect(await old).toMatchObject({name:'AbortError'})
    await newest
    expect((await f.api.load(thread)).items.some(({uri})=>uri===replyUri)).toBe(true)
    expect(f.execute).toHaveBeenCalledTimes(3)
  })

})
