import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { StreamingReq, ThreadItem, ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'
import type { LocalConversationApi } from '../../services/chatkit-local/fetch-handler'
import { createHostHarnessConversation } from './host-harness-conversation'

const THREAD = 'synthetic-original-thread'
const URI = 'https://pod.example/.data/chat/original/messages.ttl#reply'
const item: ThreadItem = {id:'reply',thread_id:THREAD,type:'assistant_message',status:'completed',content:[{type:'output_text',text:'synthetic persisted reply'}],created_at:1}
const loaded = {thread:{id:THREAD,status:{type:'active' as const},created_at:0,updated_at:0},threadUri:`https://pod.example/.data/chat/original/index.ttl#${THREAD}`,items:[{item,uri:URI}]}
const request: StreamingReq = {type:'threads.add_user_message',params:{thread_id:THREAD,input:{content:[{type:'input_text',text:'synthetic request'}]}}}
const response = (body:unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}})
const completed = (withIri=true) => response({job:{status:'completed',result:{replyText:'must not create a synthetic reply',...(withIri ? {assistantMessageIri:URI} : {})}}})
function visibility(state:'visible'|'hidden') {
  Object.defineProperty(document,'visibilityState',{configurable:true,value:state})
  document.dispatchEvent(new Event('visibilitychange'))
}
async function collect(stream: AsyncIterable<ThreadStreamEvent>) {
  const events:ThreadStreamEvent[]=[]
  try {for await (const event of stream) events.push(event);return {events,error:null}}
  catch(error){return {events,error}}
}
const cleanups:Array<()=>void>=[]

function fixture(options:{budget?:number;nextGet?:(signal?:AbortSignal,jobId?:string)=>Promise<Response>;initial?:Response|Error;multiple?:boolean}={}) {
  const baseLoad=vi.fn(async()=>loaded)
  const base:LocalConversationApi={load:baseLoad,resolveItemUri:()=>URI,uploadAttachment:vi.fn(),async *run(){}}
  let gets=0
  let posts=0
  const byJob=new Map<string,number>()
  const fetchMock=vi.fn(async(_input:RequestInfo|URL,init?:RequestInit)=>{
    if(init?.method==='POST') {
      posts+=1
      const id=options.multiple ? `synthetic-job-${posts}` : 'synthetic-job'
      if(options.initial instanceof Error) throw options.initial
      return options.initial ?? response({status:'queued',jobId:id,pollPath:`/api/host-sessions/jobs/${id}`},202)
    }
    if(init?.method!=='GET') throw new Error('unexpected method')
    gets+=1
    const id=String(_input).split('/').at(-1)!
    byJob.set(id,(byJob.get(id)??0)+1)
    if(options.multiple ? byJob.get(id)===1 : gets===1) throw new TypeError('synthetic transport interruption')
    return options.nextGet ? options.nextGet(init.signal ?? undefined,id) : completed()
  })
  const session={info:{webId:'https://owner.example/#me'},fetch:fetchMock} as unknown as Session
  const conversation=createHostHarnessConversation({baseConversation:base,session,
    threadId:THREAD,podBaseUrl:'https://pod.example/',gatewayOrigin:'https://gateway.example',pollIntervalMs:2_000,pollTimeoutMs:options.budget ?? 180_000})
  const readErrors:unknown[]=[]
  const listener=vi.fn(()=>{void conversation.load(THREAD).catch(error=>{readErrors.push(error)})})
  const unsubscribe=conversation.subscribe!(listener)
  cleanups.push(unsubscribe)
  const controller=new AbortController()
  return {conversation,baseLoad,fetchMock,listener,unsubscribe,controller,readErrors,session,byJob,
    postCount:()=>fetchMock.mock.calls.filter(([,init])=>init?.method==='POST').length,
    getCount:()=>fetchMock.mock.calls.filter(([,init])=>init?.method==='GET').length}
}
async function interrupt(f:ReturnType<typeof fixture>) {
  const initialPosts=f.postCount()
  const initialGets=f.getCount()
  const run=collect(f.conversation.run(request,f.controller.signal))
  await vi.advanceTimersByTimeAsync(0)
  visibility('hidden')
  await vi.advanceTimersByTimeAsync(2_000)
  const result=await run
  expect(result.error).toBeInstanceOf(TypeError)
  expect(result.events.map(event=>event.type)).toEqual(['progress_update'])
  expect(f.postCount()).toBe(initialPosts+1)
  expect(f.getCount()).toBe(initialGets+1)
}

beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(0);visibility('visible')})
afterEach(()=>{for(const cleanup of cleanups.splice(0)) cleanup();vi.useRealTimers()})

describe('accepted host job foreground recovery',()=>{
  it('recovers by GET plus original Pod load, then ignores repeated visibility events',async()=>{
    const f=fixture();await interrupt(f)
    visibility('visible');visibility('visible');visibility('visible')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.baseLoad).toHaveBeenCalledExactlyOnceWith(THREAD,undefined)
    expect(f.listener).toHaveBeenCalledTimes(1)
    expect(f.getCount()).toBe(2)
    for(let i=0;i<5;i++) visibility('visible')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.getCount()).toBe(2);expect(f.baseLoad).toHaveBeenCalledTimes(1);expect(f.postCount()).toBe(1)
  })
  it('keeps polling a late result on the first foreground return using the same budget',async()=>{
    let polls=0
    const f=fixture({nextGet:async()=>++polls<3 ? response({job:{status:'running'}}) : completed()})
    await interrupt(f);visibility('visible')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(f.listener).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.listener).toHaveBeenCalledTimes(1);expect(f.getCount()).toBe(4);expect(f.postCount()).toBe(1)
  })
  it('does not start parallel GETs on duplicate visible events while a request is pending',async()=>{
    let resolve!: (value:Response)=>void
    const result=new Promise<Response>(r=>{resolve=r})
    const f=fixture({nextGet:()=>result});await interrupt(f);visibility('visible')
    await vi.advanceTimersByTimeAsync(2_000)
    visibility('visible');visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.getCount()).toBe(2)
    resolve(completed());await vi.advanceTimersByTimeAsync(0)
    expect(f.listener).toHaveBeenCalledTimes(1);expect(f.postCount()).toBe(1)
  })
  it.each(['hidden','unsubscribe','abort'] as const)('cancels an in-flight recovery on %s and ignores its late response',async(mode)=>{
    let resolve!: (value:Response)=>void
    let signal:AbortSignal|undefined
    const result=new Promise<Response>(r=>{resolve=r})
    const f=fixture({nextGet:(s)=>{signal=s;return result}});await interrupt(f);visibility('visible')
    await vi.advanceTimersByTimeAsync(2_000)
    if(mode==='hidden') visibility('hidden')
    else if(mode==='unsubscribe') f.unsubscribe()
    else f.controller.abort()
    expect(signal?.aborted).toBe(true)
    resolve(completed());await vi.advanceTimersByTimeAsync(20_000)
    expect(f.listener).not.toHaveBeenCalled();expect(f.baseLoad).not.toHaveBeenCalled();expect(f.getCount()).toBe(2);expect(f.postCount()).toBe(1)
  })
  it('resumes after hiding without extending the original accepted deadline',async()=>{
    const f=fixture({budget:6_000});await interrupt(f)
    await vi.advanceTimersByTimeAsync(3_000)
    visibility('visible');await vi.advanceTimersByTimeAsync(1_000)
    expect(f.getCount()).toBe(1);expect(f.listener).not.toHaveBeenCalled()
    visibility('hidden');visibility('visible');await vi.advanceTimersByTimeAsync(60_000)
    expect(f.getCount()).toBe(1);expect(f.postCount()).toBe(1)
  })
  it('aborts a hung recovery GET at the original deadline',async()=>{
    let signal:AbortSignal|undefined
    const f=fixture({budget:7_000,nextGet:(s)=>{signal=s;return new Promise(()=>{})}})
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(5_000)
    expect(signal?.aborted).toBe(true);expect(f.listener).not.toHaveBeenCalled();expect(f.postCount()).toBe(1)
  })
  it.each([401,403,404,409,500])('does not retry HTTP %s or submit again',async(status)=>{
    const f=fixture({nextGet:async()=>response({error:'synthetic terminal response'},status)})
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(2_000)
    visibility('visible');await vi.advanceTimersByTimeAsync(60_000)
    expect(f.getCount()).toBe(2);expect(f.listener).not.toHaveBeenCalled();expect(f.postCount()).toBe(1)
  })
  it.each(['failed','expired','busy','unknown'])('does not retry terminal or invalid job %s',async(status)=>{
    const f=fixture({nextGet:async()=>response({job:{status}})})
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(2_000)
    visibility('visible');await vi.advanceTimersByTimeAsync(60_000)
    expect(f.getCount()).toBe(2);expect(f.listener).not.toHaveBeenCalled();expect(f.postCount()).toBe(1)
  })
  it('does not impose a new required receipt field on existing completed responses',async()=>{
    const f=fixture({nextGet:async()=>completed(false)});await interrupt(f)
    visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.listener).toHaveBeenCalledTimes(1);expect(f.baseLoad).toHaveBeenCalledTimes(1);expect(f.readErrors).toEqual([])
  })
  it.each(['stale','failure'] as const)('does not acknowledge %s history and retries it without creating a reply',async(mode)=>{
    const f=fixture();await interrupt(f)
    if(mode==='stale') f.baseLoad.mockResolvedValueOnce({...loaded,items:[]})
    else f.baseLoad.mockRejectedValueOnce(new Error('synthetic read failure'))
    visibility('visible');await vi.advanceTimersByTimeAsync(2_000)
    expect(f.readErrors).toHaveLength(1);expect(f.baseLoad).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.baseLoad).toHaveBeenCalledTimes(2);expect(f.getCount()).toBe(2)
    visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.baseLoad).toHaveBeenCalledTimes(2);expect(f.postCount()).toBe(1)
  })
  it('does not poll an unknown POST outcome or a normal 200 completion',async()=>{
    for(const initial of [new TypeError('unknown post outcome'),response({status:'continued',replyText:'normal response'})]) {
      const f=fixture({initial});await collect(f.conversation.run(request));visibility('hidden');visibility('visible')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.getCount()).toBe(0);expect(f.postCount()).toBe(1);expect(f.listener).not.toHaveBeenCalled();f.unsubscribe()
    }
  })
  it('switching to a different adapter cannot resume the old job',async()=>{
    const old=fixture();await interrupt(old);old.unsubscribe()
    const current=fixture();visibility('visible');await vi.advanceTimersByTimeAsync(60_000)
    expect(old.getCount()).toBe(1);expect(old.listener).not.toHaveBeenCalled();expect(current.fetchMock).not.toHaveBeenCalled()
  })
  it('coalesces pending receipt loads and never imports a pre-hide result after returning',async()=>{
    let resolve!: (value:typeof loaded)=>void
    const oldRead=new Promise<typeof loaded>(r=>{resolve=r})
    const f=fixture();await interrupt(f)
    f.baseLoad.mockReturnValueOnce(oldRead)
    visibility('visible');await vi.advanceTimersByTimeAsync(2_000)
    const concurrent=f.conversation.load(THREAD).catch(error=>error)
    expect(f.baseLoad).toHaveBeenCalledTimes(1)
    visibility('hidden');visibility('visible')
    resolve(loaded);await vi.advanceTimersByTimeAsync(0)
    expect(await concurrent).toMatchObject({name:'AbortError'})
    expect(f.readErrors).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.baseLoad).toHaveBeenCalledTimes(2);expect(f.postCount()).toBe(1)
  })
  it('ignores a late job response after the live session account changes',async()=>{
    let resolve!: (value:Response)=>void
    const pending=new Promise<Response>(r=>{resolve=r})
    const f=fixture({nextGet:()=>pending});await interrupt(f);visibility('visible')
    await vi.advanceTimersByTimeAsync(2_000)
    f.session.info.webId='https://different-owner.example/#me'
    resolve(completed());await vi.advanceTimersByTimeAsync(10_000)
    expect(f.listener).not.toHaveBeenCalled();expect(f.baseLoad).not.toHaveBeenCalled()
    visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.getCount()).toBe(2);expect(f.postCount()).toBe(1)
  })
  it('rejects a mismatched job identity instead of treating its completed reply as ours',async()=>{
    const f=fixture({nextGet:async()=>response({job:{jobId:'different-job',status:'completed',result:{assistantMessageIri:URI}}})})
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.listener).not.toHaveBeenCalled();expect(f.baseLoad).not.toHaveBeenCalled();expect(f.getCount()).toBe(2)
  })
  it('does not accept an IRI from a different original thread',async()=>{
    const f=fixture({nextGet:async()=>response({job:{status:'completed',result:{threadIri:'https://pod.example/other-thread',assistantMessageIri:URI}}})})
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(10_000)
    expect(f.readErrors).toHaveLength(1);expect(f.baseLoad).toHaveBeenCalledTimes(1);expect(f.postCount()).toBe(1)
  })

  it.each([401,403])('V2 RED: history %s stops automatic reads but allows explicit read recovery',async(status)=>{
    const f=fixture();await interrupt(f)
    f.baseLoad.mockRejectedValue(Object.assign(new Error(`HTTP ${status} permission revoked`),{status}))
    visibility('visible');await vi.advanceTimersByTimeAsync(8_000)
    expect(f.baseLoad).toHaveBeenCalledTimes(1)
    visibility('hidden');visibility('visible');await vi.advanceTimersByTimeAsync(4_000)
    expect(f.baseLoad).toHaveBeenCalledTimes(1)
    f.baseLoad.mockResolvedValue(loaded)
    expect(await f.conversation.load(THREAD)).toEqual(loaded)
    expect(f.postCount()).toBe(1)
  })
  it.each(['deadline','abort'] as const)('V2 RED: a first pending %s cannot starve the next accepted job',async(mode)=>{
    const first=new AbortController()
    const f=fixture({multiple:true,budget:10_000,nextGet:async(_signal,id)=>id==='synthetic-job-1' ? (mode==='deadline' ? response({job:{status:'running'}}) : new Promise(()=>{})) : completed()})
    const firstRun=collect(f.conversation.run(request,first.signal))
    await vi.advanceTimersByTimeAsync(0);visibility('hidden');await vi.advanceTimersByTimeAsync(2_000)
    expect((await firstRun).error).toBeInstanceOf(TypeError)
    await vi.advanceTimersByTimeAsync(2_000)
    await interrupt(f)
    visibility('visible');await vi.advanceTimersByTimeAsync(2_000)
    if(mode==='abort') first.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(f.byJob.get('synthetic-job-2')).toBe(2)
    expect(f.baseLoad).toHaveBeenCalledTimes(1)
    expect(f.postCount()).toBe(2)
  })

  it('V2 RED: a throwing subscriber must not leave an idle polling loop',async()=>{
    const f=fixture();f.unsubscribe()
    const broken=vi.fn(()=>{throw new Error('synthetic listener failure')})
    const remove=f.conversation.subscribe!(broken);cleanups.push(remove)
    await interrupt(f);visibility('visible');await vi.advanceTimersByTimeAsync(4_000)
    expect(broken).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    const healthy=vi.fn(()=>{void f.conversation.load(THREAD)})
    cleanups.push(f.conversation.subscribe!(healthy))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(healthy).toHaveBeenCalledTimes(1);expect(f.baseLoad).toHaveBeenCalledTimes(1);expect(f.postCount()).toBe(1)
  })

})
