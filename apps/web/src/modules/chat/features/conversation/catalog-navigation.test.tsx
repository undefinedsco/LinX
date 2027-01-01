import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { useLocalChatRuntime } from './useLocalChatRuntime'
import { useHostSessionThreads } from '../host-sessions/direct-chat-threads'
import { HostSessionListView } from '../../components/HostSessionListView'
import { useHostSessionsCatalog } from '../host-sessions/host-harness-catalog'

const state = vi.hoisted(() => ({ db: null as any, session: null as any, scope: 'alice', chats: [] as any[] }))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({db:state.db,scopeKey:state.scope}) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({session:state.session}) }))
vi.mock('@/modules/favorites/collections', () => ({ useFavoriteList: () => ({data:[]}) }))
vi.mock('@/modules/login/login-utils', () => ({ requestSessionRecovery: vi.fn() }))
vi.mock('@/lib/matrix/usePodInterfaceAccess', () => ({ usePodInterfaceAccess: () => null }))
vi.mock('@tanstack/react-db', async (importOriginal) => ({...await importOriginal<typeof import('@tanstack/react-db')>(),useLiveQuery: () => ({data:state.chats})}))
vi.mock('../../collections', () => ({chatCollection:{},useThreadList:() => ({data:[]}),projectChatSummary:vi.fn(async () => {})}))

const pod = 'https://qa.invalid/alice/'
const chatId = 'host-harness:codex'
const target = {sessionKey:'codex:device-a:old',harnessId:'codex',harnessName:'Codex',nativeSessionId:'old',deviceId:'device-a',title:'same title',status:'idle',resumable:true,updatedAt:'2027-01-01T00:00:00Z',deviceOnline:true}
const other = {...target,sessionKey:'codex:device-b:old',deviceId:'device-b'}
const virtual = {'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any

function setup() {
  const calls: Array<{url:string, method:string}> = []
  const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)); calls.push({url:url.toString(),method:init?.method ?? 'GET'})
    if (url.pathname === '/api/host-sessions') return new Response(JSON.stringify({sessions:url.searchParams.has('harness') ? [target,other] : []}),{status:200,headers:{'Content-Type':'application/json'}})
    if (url.pathname.endsWith('/messages')) {
      const device = decodeURIComponent(url.pathname).includes(other.sessionKey) ? other : target
      return new Response(JSON.stringify({sessionKey:device.sessionKey,harnessId:'codex',nativeSessionId:'old',deviceId:device.deviceId,messages:[{key:'synthetic-answer',role:'assistant',content:`EXPECTED-${device.deviceId}`,createdAt:'2027-01-01T00:00:00Z'}],pageInfo:{version:1,oldestCursor:'o',newestCursor:'n',hasOlder:false,hasNewer:false},deviceOnline:true}),{status:200,headers:{'Content-Type':'application/json'}})
    }
    return new Response('',{status:404})
  })
  const db = {getPodUrl:()=>pod,getDialect:()=>({getPodUrl:()=>pod,getWebId:()=>`${pod}profile/card#me`,getAuthenticatedFetch:()=>network}),getSession:()=>state.session,resolveRowIri:(_:unknown,v:{id:string})=>`${pod}.data/${v.id}`,select:vi.fn(()=>({from:vi.fn(()=>({where:vi.fn().mockReturnThis(),orderBy:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),execute:vi.fn(async()=>[])}))}))}
  state.db = db; state.scope = `no-session-id:${pod}profile/card#me:pod=${pod}`; state.chats = []
  state.session = {info:{webId:`${pod}profile/card#me`,isLoggedIn:true},fetch:network}
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
  const wrapper = ({children}:{children:React.ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return {calls,network,db,wrapper}
}

describe('catalog navigation through shared runtime', () => {
  it('opens a discovered exact device session and returns to the list without sending', async () => {
    const f = setup()
    const view = renderHook(() => ({list:useHostSessionThreads({chatId,activeChat:virtual,fallbackThreads:[],enabled:true}),shared:useHostSessionsCatalog()}),{wrapper:f.wrapper})
    await waitFor(() => expect(f.calls.some(x=>x.url.includes('/api/host-sessions'))).toBe(true))
    await act(async()=>{await view.result.current.list.findMoreSessions()})
    await waitFor(()=>expect(view.result.current.shared.entriesForChat(chatId).map(x=>x.sessionKey)).toContain(target.sessionKey))
    expect(view.result.current.shared.entries.map(x=>x.sessionKey)).not.toContain(target.sessionKey)
    expect(view.result.current.list.threads.map(x=>x.id)).toEqual(expect.arrayContaining([target.sessionKey,other.sessionKey]))
    const choose = vi.fn()
    const list = render(<HostSessionListView threads={view.result.current.list.threads} onBack={vi.fn()} onSelectThread={choose} />, {wrapper:f.wrapper})
    const rows = screen.getAllByTestId('host-session-row')
    fireEvent.click(rows.find(row => row.getAttribute('data-thread-id') === target.sessionKey)!)
    expect(choose).toHaveBeenCalledWith(target.sessionKey)
    let selected = choose.mock.calls[0][0] as string
    const runtime = renderHook(() => useLocalChatRuntime({session:state.session,selectedChatId:chatId,selectedThreadId:selected,sendDisabled:false}),{wrapper:f.wrapper})
    let loaded: any
    await act(async()=>{loaded = await runtime.result.current.conversation.load(selected,chatId)})
    expect(JSON.stringify(loaded)).toContain('EXPECTED-device-a')
    const read = f.calls.find(x=>new URL(x.url).pathname.endsWith('/messages'))
    expect(read).toBeDefined()
    expect(decodeURIComponent(new URL(read!.url).pathname)).toContain(target.sessionKey)
    selected = other.sessionKey
    runtime.rerender()
    await act(async()=>{loaded = await runtime.result.current.conversation.load(selected,chatId)})
    expect(JSON.stringify(loaded)).toContain('EXPECTED-device-b')
    expect(f.calls.some(x=>decodeURIComponent(new URL(x.url).pathname).includes(other.sessionKey))).toBe(true)
    expect(f.calls.every(x=>x.method === 'GET')).toBe(true)
    runtime.unmount()
    list.unmount()
    expect(view.result.current.list.threads.map(x=>x.id)).toContain(target.sessionKey)
  })
  it('does not carry discovered entries or resolve an old target after account and Pod change', async () => {
    const f = setup()
    state.chats = [{id:chatId,...virtual}]
    const view = renderHook(() => ({list:useHostSessionThreads({chatId,activeChat:virtual,fallbackThreads:[],enabled:true}),shared:useHostSessionsCatalog()}),{wrapper:f.wrapper})
    await act(async()=>{await view.result.current.list.findMoreSessions()})
    await waitFor(()=>expect(view.result.current.shared.entriesForChat(chatId).map(x=>x.sessionKey)).toContain(target.sessionKey))
    const runtime = renderHook(() => useLocalChatRuntime({session:state.session,selectedChatId:chatId,selectedThreadId:target.sessionKey,sendDisabled:false}),{wrapper:f.wrapper})
    const bobPod = 'https://qa.invalid/bob/'
    const bobFetch = vi.fn(async ()=>new Response(JSON.stringify({sessions:[]}),{status:200,headers:{'Content-Type':'application/json'}}))
    state.session = {info:{webId:`${bobPod}profile/card#me`,isLoggedIn:true},fetch:bobFetch}
    state.db = {...f.db,getPodUrl:()=>bobPod,getDialect:()=>({getPodUrl:()=>bobPod,getWebId:()=>`${bobPod}profile/card#me`,getAuthenticatedFetch:()=>bobFetch}),getSession:()=>state.session}
    state.scope = `no-session-id:${bobPod}profile/card#me:pod=${bobPod}`
    state.chats = []
    view.rerender(); runtime.rerender()
    await waitFor(()=>expect(view.result.current.shared.entries).toEqual([]))
    expect(view.result.current.shared.entriesForChat(chatId)).toEqual([])
    await expect(runtime.result.current.conversation.load(target.sessionKey,chatId)).rejects.toThrow('会话身份尚未确认')
    expect(bobFetch.mock.calls.every(call=>!String(call[0]).includes('/messages'))).toBe(true)
  })

  it('fails closed when one session key claims conflicting device identities', async () => {
    const f = setup()
    const shared = renderHook(()=>useHostSessionsCatalog(),{wrapper:f.wrapper})
    let accepted = true
    await act(async()=>{
      accepted = shared.result.current.addDiscovered([target,{...target,deviceId:'device-b'}],f.db as any,chatId)
    })
    expect(accepted).toBe(false)
    expect(shared.result.current.entries.some(row=>row.sessionKey === target.sessionKey)).toBe(false)
    expect(shared.result.current.entriesForChat(chatId).some(row=>row.sessionKey === target.sessionKey)).toBe(false)
  })

  it('rejects a conflicting device update without merging it into the source chat', async () => {
    const f = setup()
    const shared = renderHook(()=>useHostSessionsCatalog(),{wrapper:f.wrapper})
    await act(async()=>{
      expect(shared.result.current.addDiscovered([target],f.db as any,'chat-a')).toBe(true)
    })
    await waitFor(()=>expect(shared.result.current.entriesForChat('chat-a')).toHaveLength(1))
    await act(async()=>{
      expect(shared.result.current.addDiscovered([{...target,deviceId:'device-b'}],f.db as any,'chat-a')).toBe(false)
    })
    const scoped = shared.result.current.entriesForChat('chat-a')
    expect(scoped.filter(row=>row.sessionKey === target.sessionKey)).toHaveLength(1)
    expect(scoped.find(row=>row.sessionKey === target.sessionKey)?.deviceId).toBe('device-a')
    expect(shared.result.current.entriesForChat('chat-b')).toEqual([])
  })

  it('keeps discovered entries bound to the source chat without showing or opening them in another chat', async () => {
    const f = setup()
    const chatA = 'host-harness:codex-a'
    const chatB = 'host-harness:codex-b'
    const chatARow = {id:chatA,...virtual}
    const chatBRow = {id:chatB,...virtual}
    state.chats = [chatARow, chatBRow]
    const view = renderHook(()=>({
      shared:useHostSessionsCatalog(),
      listA:useHostSessionThreads({chatId:chatA,activeChat:chatARow,fallbackThreads:[],enabled:true}),
      listB:useHostSessionThreads({chatId:chatB,activeChat:chatBRow,fallbackThreads:[],enabled:true}),
    }),{wrapper:f.wrapper})
    await act(async()=>{
      expect(view.result.current.shared.addDiscovered([target],f.db as any,chatA)).toBe(true)
    })
    await waitFor(()=>expect(view.result.current.listA.threads.map(row=>row.id)).toContain(target.sessionKey))
    expect(view.result.current.listB.threads.map(row=>row.id)).not.toContain(target.sessionKey)
    expect(view.result.current.shared.isDiscoveredForChat(chatA,target.sessionKey)).toBe(true)
    expect(view.result.current.shared.isDiscoveredForChat(chatB,target.sessionKey)).toBe(false)

    const runtimeA = renderHook(()=>useLocalChatRuntime({session:state.session,selectedChatId:chatA,selectedThreadId:target.sessionKey,sendDisabled:false}),{wrapper:f.wrapper})
    let loaded: any
    await act(async()=>{loaded = await runtimeA.result.current.conversation.load(target.sessionKey,chatA)})
    expect(JSON.stringify(loaded)).toContain('EXPECTED-device-a')

    const runtimeB = renderHook(()=>useLocalChatRuntime({session:state.session,selectedChatId:chatB,selectedThreadId:target.sessionKey,sendDisabled:false}),{wrapper:f.wrapper})
    await expect(runtimeB.result.current.conversation.load(target.sessionKey,chatB)).rejects.toThrow('会话身份尚未确认')
    expect(view.result.current.listA.threads.map(row=>row.id)).toContain(target.sessionKey)
  })

  it('deduplicates repeated discovered refreshes and retains earlier pages across queries', async () => {
    const f = setup()
    const shared = renderHook(()=>useHostSessionsCatalog(),{wrapper:f.wrapper})
    const makeEntry = (page:number,index:number) => ({
      ...target,
      sessionKey:`codex:device-a:${page}-${index}`,
      nativeSessionId:`${page}-${index}`,
      title:`page-${page}-${index}`,
    })
    for (let page = 0; page < 3; page += 1) {
      const batch = Array.from({length:200},(_,index)=>makeEntry(page,index))
      await act(async()=>{
        expect(shared.result.current.addDiscovered(batch,f.db as any,'chat-a')).toBe(true)
      })
    }
    await act(async()=>{
      expect(shared.result.current.addDiscovered([{...makeEntry(0,0),title:'updated'}],f.db as any,'chat-a')).toBe(true)
    })
    await waitFor(()=>expect(shared.result.current.entriesForChat('chat-a').find(row=>row.sessionKey === 'codex:device-a:0-0')?.title).toBe('updated'))
    expect(shared.result.current.entriesForChat('chat-a')).toHaveLength(600)
    const first = shared.result.current.entriesForChat('chat-a').find(row=>row.sessionKey === 'codex:device-a:0-0')
    expect(first?.title).toBe('updated')
    expect(shared.result.current.entriesForChat('chat-a').some(row=>row.sessionKey === 'codex:device-a:0-0')).toBe(true)
    expect(shared.result.current.entriesForChat('chat-a').some(row=>row.sessionKey === 'codex:device-a:2-199')).toBe(true)
  })

  it('uses the normal conversation for an identified local chat while blocking unknown selection', () => {
    const f = setup()
    state.chats = [{id:'local-chat',title:'Local chat',metadata:{}}]
    const local = renderHook(()=>useLocalChatRuntime({session:state.session,selectedChatId:'local-chat',selectedThreadId:'thread-1',sendDisabled:false}),{wrapper:f.wrapper})
    expect(local.result.current.isHostHarness).toBe(false)
    expect(local.result.current.conversation).toBe(local.result.current.localFetch.conversation)
    state.chats = []
    local.rerender()
    expect(local.result.current.conversation).not.toBe(local.result.current.localFetch.conversation)
  })

  it('opens a discovered row bound to a normal chat whose metadata omits harness', async () => {
    const f = setup()
    state.chats = [{id:'normal-worker',title:'Worker',metadata:{}}]
    const shared = renderHook(()=>useHostSessionsCatalog(),{wrapper:f.wrapper})
    await act(async()=>{ expect(shared.result.current.addDiscovered([target],f.db as any,'normal-worker')).toBe(true) })
    const runtime = renderHook(()=>useLocalChatRuntime({session:state.session,selectedChatId:'normal-worker',selectedThreadId:target.sessionKey,sendDisabled:false}),{wrapper:f.wrapper})
    expect(runtime.result.current.isHostHarness).toBe(true)
    let loaded: any
    await act(async()=>{loaded = await runtime.result.current.conversation.load(target.sessionKey,'normal-worker')})
    expect(JSON.stringify(loaded)).toContain('EXPECTED-device-a')
    expect(shared.result.current.isDiscoveredForChat('other-worker',target.sessionKey)).toBe(false)
  })

  for (const total of [201, 401]) {
    it(`pages through ${total} catalog sessions and opens a session from the last page without sending`, async () => {
      const pod = 'https://qa.invalid/alice/'
      const chatId = 'host-harness:codex'
      const virtual = {'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any
      const entries = Array.from({length: total}, (_, index) => ({
        ...target,
        sessionKey: `codex:device-a:${index}`,
        nativeSessionId: `native-${index}`,
        title: `session-${index}`,
      }))
      const calls: Array<{url:string,method:string}> = []
      const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        calls.push({url:url.toString(),method:init?.method ?? 'GET'})
        if (url.pathname === '/api/host-sessions') {
          if (!url.searchParams.has('page')) {
            return new Response(JSON.stringify({sessions:[]}),{status:200,headers:{'Content-Type':'application/json'}})
          }
          if (url.searchParams.get('page') === 'latest') {
            return new Response(JSON.stringify({sessions:entries.slice(0,200),catalogPage:{version:1,nextCursor:'cursor-1',hasOlder:true}}),{status:200,headers:{'Content-Type':'application/json'}})
          }
          if (url.searchParams.get('page') === 'before' && url.searchParams.get('cursor') === 'cursor-1') {
            const hasMore = total > 400
            return new Response(JSON.stringify({sessions:entries.slice(200,400),catalogPage:{version:1,nextCursor:hasMore?'cursor-2':null,hasOlder:hasMore}}),{status:200,headers:{'Content-Type':'application/json'}})
          }
          if (url.searchParams.get('page') === 'before' && url.searchParams.get('cursor') === 'cursor-2' && total > 400) {
            return new Response(JSON.stringify({sessions:entries.slice(400),catalogPage:{version:1,nextCursor:null,hasOlder:false}}),{status:200,headers:{'Content-Type':'application/json'}})
          }
          return new Response(JSON.stringify({error:'cursor_invalid'}),{status:400,headers:{'Content-Type':'application/json'}})
        }
        if (url.pathname.endsWith('/messages')) {
          const sessionKey = decodeURIComponent(url.pathname.split('/')[3] ?? '')
          return new Response(JSON.stringify({
            sessionKey,
            harnessId:'codex',
            harnessName:'Codex',
            nativeSessionId:'native-old',
            deviceId:'device-a',
            messages:[{key:`answer-${sessionKey}`,role:'assistant',content:`EXPECTED-${sessionKey}`,createdAt:'2027-01-01T00:00:00Z'}],
            pageInfo:{version:1,oldestCursor:'o',newestCursor:'n',hasOlder:false,hasNewer:false},
            deviceOnline:true,
          }),{status:200,headers:{'Content-Type':'application/json'}})
        }
        return new Response('',{status:404})
      })
      const db = {
        getPodUrl:()=>pod,
        getDialect:()=>({getPodUrl:()=>pod,getWebId:()=>`${pod}profile/card#me`,getAuthenticatedFetch:()=>network}),
        getSession:()=>state.session,
        resolveRowIri:(_:unknown,v:{id:string})=>`${pod}.data/${v.id}`,
        select:vi.fn(()=>({from:vi.fn(()=>({where:vi.fn().mockReturnThis(),orderBy:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),execute:vi.fn(async()=>[])}))})),
      }
      state.db = db
      state.scope = `no-session-id:${pod}profile/card#me:pod=${pod}`
      state.chats = []
      state.session = {info:{webId:`${pod}profile/card#me`,isLoggedIn:true},fetch:network}
      const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
      const wrapper = ({children}:{children:React.ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>

      const view = renderHook(() => useHostSessionThreads({chatId,activeChat:virtual,fallbackThreads:[],enabled:true}),{wrapper})
      expect(view.result.current.lookupPageState).toBe('initial')
      const expectedPages = total > 400 ? 3 : 2
      for (let page = 0; page < expectedPages; page += 1) {
        await act(async()=>{await view.result.current.findMoreSessions()})
      }
      expect(view.result.current.lookupPageState).toBe('end')
      expect(view.result.current.lookupStatus).toBe('done')
      expect(view.result.current.threads).toHaveLength(total)
      const last = entries[total - 1]
      expect(view.result.current.threads.map(row=>row.id)).toContain(last.sessionKey)

      const catalogCalls = () => calls.filter(call => new URL(call.url).pathname === '/api/host-sessions')
      expect(catalogCalls().every(call => {
        const keys = [...new URL(call.url).searchParams.keys()]
        return keys.every(key => ['cursor','harness','limit','page'].includes(key))
      })).toBe(true)
      const beforeCount = catalogCalls().length
      await act(async()=>{await view.result.current.findMoreSessions()})
      expect(catalogCalls()).toHaveLength(beforeCount)

      const runtime = renderHook(() => useLocalChatRuntime({session:state.session,selectedChatId:chatId,selectedThreadId:last.sessionKey,sendDisabled:false}),{wrapper})
      let loaded: any
      await act(async()=>{loaded = await runtime.result.current.conversation.load(last.sessionKey,chatId)})
      expect(JSON.stringify(loaded)).toContain(`EXPECTED-${last.sessionKey}`)
      const read = calls.find(call => new URL(call.url).pathname.endsWith('/messages'))
      expect(read).toBeDefined()
      expect(decodeURIComponent(new URL(read!.url).pathname)).toContain(last.sessionKey)
      expect(calls.every(call => call.method === 'GET')).toBe(true)
      runtime.unmount()
      view.unmount()
    })
  }

  it('finds the 401st colocated-native session by real button clicks, opens only the chosen device, and returns without sending', async () => {
    window.localStorage.clear()
    const pod = 'https://qa.invalid/alice/'
    const chatId = 'host-harness:codex'
    const virtual = {'@id':'',metadata:{source:'host-harness',harnessId:'codex',catalogOnly:true}} as any
    const keyword = 'needle-title'
    const base = {
      harnessId:'codex',
      harnessName:'Codex',
      status:'idle',
      resumable:true,
      updatedAt:'2027-01-01T00:00:00Z',
      deviceOnline:true,
    }
    const sibling = {
      ...base,
      sessionKey:'codex:device-a:native-400',
      nativeSessionId:'native-400',
      deviceId:'device-a',
      title:`${keyword}-400-a`,
    }
    const targetEntry = {
      ...base,
      sessionKey:'codex:device-b:native-400',
      nativeSessionId:'native-400',
      deviceId:'device-b',
      title:`${keyword}-400-b`,
    }
    const entries = Array.from({length:401}, (_, index) => {
      if (index === 399) return sibling
      if (index === 400) return targetEntry
      return {
        ...base,
        sessionKey:`codex:device-a:native-${index}`,
        nativeSessionId:`native-${index}`,
        deviceId:'device-a',
        title:`${keyword}-${index}`,
      }
    })
    const calls: Array<{url:string,method:string}> = []
    const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({url:url.toString(),method:init?.method ?? 'GET'})
      if (url.pathname === '/api/host-sessions') {
        if (!url.searchParams.has('page')) {
          return new Response(JSON.stringify({sessions:[]}),{status:200,headers:{'Content-Type':'application/json'}})
        }
        if (url.searchParams.get('page') === 'latest') {
          return new Response(JSON.stringify({sessions:entries.slice(0,200),catalogPage:{version:1,nextCursor:'cursor-1',hasOlder:true}}),{status:200,headers:{'Content-Type':'application/json'}})
        }
        if (url.searchParams.get('page') === 'before' && url.searchParams.get('cursor') === 'cursor-1') {
          return new Response(JSON.stringify({sessions:entries.slice(200,400),catalogPage:{version:1,nextCursor:'cursor-2',hasOlder:true}}),{status:200,headers:{'Content-Type':'application/json'}})
        }
        if (url.searchParams.get('page') === 'before' && url.searchParams.get('cursor') === 'cursor-2') {
          return new Response(JSON.stringify({sessions:entries.slice(400),catalogPage:{version:1,nextCursor:null,hasOlder:false}}),{status:200,headers:{'Content-Type':'application/json'}})
        }
        return new Response(JSON.stringify({error:'cursor_invalid'}),{status:400,headers:{'Content-Type':'application/json'}})
      }
      if (url.pathname.endsWith('/messages')) {
        const sessionKey = decodeURIComponent(url.pathname.split('/')[3] ?? '')
        const device = sessionKey === sibling.sessionKey ? 'device-a' : sessionKey === targetEntry.sessionKey ? 'device-b' : 'other'
        const deviceId = device === 'other' ? 'device-a' : device
        return new Response(JSON.stringify({
          sessionKey,
          harnessId:'codex',
          harnessName:'Codex',
          nativeSessionId:'native-400',
          deviceId,
          messages:[{key:`answer-${sessionKey}`,role:'assistant',content:`EXPECTED-${device}`,createdAt:'2027-01-01T00:00:00Z'}],
          pageInfo:{version:1,oldestCursor:'o',newestCursor:'n',hasOlder:false,hasNewer:false},
          deviceOnline:true,
        }),{status:200,headers:{'Content-Type':'application/json'}})
      }
      return new Response('',{status:404})
    })
    const db = {
      getPodUrl:()=>pod,
      getDialect:()=>({getPodUrl:()=>pod,getWebId:()=>`${pod}profile/card#me`,getAuthenticatedFetch:()=>network}),
      getSession:()=>state.session,
      resolveRowIri:(_:unknown,v:{id:string})=>`${pod}.data/${v.id}`,
      select:vi.fn(()=>({from:vi.fn(()=>({where:vi.fn().mockReturnThis(),orderBy:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis(),execute:vi.fn(async()=>[])}))})),
    }
    state.db = db
    state.scope = `no-session-id:${pod}profile/card#me:pod=${pod}`
    state.chats = []
    state.session = {info:{webId:`${pod}profile/card#me`,isLoggedIn:true},fetch:network}
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
    const wrapper = ({children}:{children:React.ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const onNewSession = vi.fn()
    const probe: {selected: string | null; runtime: any} = {selected:null,runtime:null}

    function ComposedCatalogLevel2() {
      const [selected, setSelected] = useState<string | null>(null)
      const list = useHostSessionThreads({chatId,activeChat:virtual,fallbackThreads:[],enabled:true})
      const runtime = useLocalChatRuntime({session:state.session,selectedChatId:chatId,selectedThreadId:selected ?? '',sendDisabled:false})
      probe.selected = selected
      probe.runtime = runtime
      return (
        <HostSessionListView
          chatTitle="Codex"
          threads={list.threads}
          selectedThreadId={selected}
          isLoading={list.isLoading}
          onFindMoreSessions={list.canFindMoreSessions ? () => { void list.findMoreSessions() } : undefined}
          lookupStatus={list.lookupStatus}
          lookupPageState={list.lookupPageState}
          isCompact={false}
          onBack={() => setSelected(null)}
          onSelectThread={setSelected}
          onNewSession={onNewSession}
        />
      )
    }

    const view = render(<ComposedCatalogLevel2 />, {wrapper})
    const catalogCalls = () => calls.filter(call => new URL(call.url).pathname === '/api/host-sessions')
    const messageCalls = () => calls.filter(call => new URL(call.url).pathname.endsWith('/messages'))

    await waitFor(() => expect(catalogCalls()).toHaveLength(1))
    expect(catalogCalls().some(call => {
      const params = new URL(call.url).searchParams
      return params.has('page') || params.has('cursor')
    })).toBe(false)
    expect(messageCalls()).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', {name:'搜索会话'}))
    const input = screen.getByRole('textbox', {name:'搜索会话'})
    fireEvent.change(input, {target:{value:keyword}})
    expect(catalogCalls()).toHaveLength(1)
    expect(messageCalls()).toHaveLength(0)
    expect(probe.selected).toBeNull()

    const initialAction = screen.getByRole('button', {name:'查询此类型最近 200 个会话'})
    expect(initialAction).toBeEnabled()
    fireEvent.click(initialAction)
    await waitFor(() => expect(catalogCalls()).toHaveLength(2))
    await waitFor(() => expect(screen.getAllByTestId('host-session-row').length).toBeGreaterThan(0))
    expect(screen.getAllByTestId('host-session-row').some(row => row.getAttribute('data-thread-id') === targetEntry.sessionKey)).toBe(false)
    const moreAction = screen.getByRole('button', {name:'查询更早会话'})
    expect(moreAction).toBeEnabled()
    fireEvent.click(moreAction)
    await waitFor(() => expect(catalogCalls()).toHaveLength(3))
    await waitFor(() => expect(screen.getAllByTestId('host-session-row')).toHaveLength(400))
    expect(screen.getAllByTestId('host-session-row').some(row => row.getAttribute('data-thread-id') === targetEntry.sessionKey)).toBe(false)
    const moreActionAgain = screen.getByRole('button', {name:'查询更早会话'})
    expect(moreActionAgain).toBeEnabled()
    fireEvent.click(moreActionAgain)
    await waitFor(() => expect(catalogCalls()).toHaveLength(4))
    await waitFor(() => expect(screen.getAllByTestId('host-session-row')).toHaveLength(401))
    expect(screen.queryByRole('button', {name:'查询更早会话'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button', {name:'查询此类型最近 200 个会话'})).not.toBeInTheDocument()
    expect(screen.getAllByTestId('host-session-row').some(row => row.getAttribute('data-thread-id') === targetEntry.sessionKey)).toBe(true)

    expect(catalogCalls().map(call => {
      const params = new URL(call.url).searchParams
      return {
        page: params.get('page'),
        cursor: params.get('cursor'),
        limit: params.get('limit'),
        harness: params.get('harness'),
        keys: [...params.keys()].sort(),
      }
    })).toEqual([
      {page:null,cursor:null,limit:'200',harness:null,keys:['limit']},
      {page:'latest',cursor:null,limit:'200',harness:'codex',keys:['harness','limit','page']},
      {page:'before',cursor:'cursor-1',limit:'200',harness:'codex',keys:['cursor','harness','limit','page']},
      {page:'before',cursor:'cursor-2',limit:'200',harness:'codex',keys:['cursor','harness','limit','page']},
    ])

    const targetRow = screen.getAllByTestId('host-session-row').find(row => row.getAttribute('data-thread-id') === targetEntry.sessionKey)!
    fireEvent.click(targetRow)
    await waitFor(() => expect(probe.selected).toBe(targetEntry.sessionKey))
    let loaded: any
    await act(async () => {
      loaded = await probe.runtime.conversation.load(targetEntry.sessionKey, chatId)
    })
    expect(JSON.stringify(loaded)).toContain('EXPECTED-device-b')
    expect(JSON.stringify(loaded)).not.toContain('EXPECTED-device-a')
    expect(messageCalls()).toHaveLength(1)
    const readCall = new URL(messageCalls()[0].url)
    expect(messageCalls()[0].method).toBe('GET')
    expect(decodeURIComponent(readCall.pathname)).toContain(targetEntry.sessionKey)
    expect(decodeURIComponent(readCall.pathname)).not.toContain(sibling.sessionKey)

    fireEvent.click(screen.getByRole('button', {name:'返回聊天列表'}))
    await waitFor(() => expect(probe.selected).toBeNull())
    expect(screen.getAllByTestId('host-session-row').some(row => row.getAttribute('data-thread-id') === targetEntry.sessionKey)).toBe(true)
    const totalBeforeSettle = calls.length
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    expect(calls).toHaveLength(totalBeforeSettle)
    expect(messageCalls()).toHaveLength(1)
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(calls.some(call => /\/start\b|\/new\b|\/promote\b|\/demote\b/.test(new URL(call.url).pathname))).toBe(false)
    expect(calls.some(call => call.url.includes(keyword))).toBe(false)
    expect(onNewSession).not.toHaveBeenCalled()
    view.unmount()
  })

})
