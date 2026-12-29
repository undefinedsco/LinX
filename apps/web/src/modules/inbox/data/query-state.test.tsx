import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { queryClient } from '@/providers/query-provider'
import { useInboxReadState } from './query-state'

afterEach(() => { cleanup(); queryClient.clear() })
it.each(['approvals', 'audit', 'notifications', 'inputRequests'])('observes %s read errors and recovery without starting a second query', async key => {
  const view = renderHook(() => useInboxReadState())
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
  await act(async () => {
    await queryClient.fetchQuery({ queryKey: ['inbox', key], retry: false,
      queryFn: () => Promise.reject(new Error('synthetic read failure')) }).catch(() => {})
  })
  await waitFor(() => expect(view.result.current.isError).toBe(true))
  await act(async () => {
    await queryClient.fetchQuery({ queryKey: ['inbox', key], queryFn: async () => [] })
  })
  await waitFor(() => expect(view.result.current.isError).toBe(false))
  expect(queryClient.getQueryCache().getAll()).toHaveLength(1)
})
it('does not confuse unrelated failures with inbox reads', async () => {
  const view = renderHook(() => useInboxReadState())
  await act(async () => {
    await queryClient.fetchQuery({ queryKey: ['chats'], retry: false,
      queryFn: () => Promise.reject(new Error('synthetic unrelated failure')) }).catch(() => {})
  })
  expect(view.result.current.isError).toBe(false)
})
