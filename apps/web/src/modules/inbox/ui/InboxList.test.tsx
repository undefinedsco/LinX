import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { InboxList, type InboxListProps } from './InboxList'

it('keeps refresh and retry usable while another inbox read is still pending', () => {
  const onRefresh = vi.fn()
  const props: InboxListProps = {
    filter: 'pending', setFilter: vi.fn(), selectedItemId: null, selectItem: vi.fn(),
    items: [], isLoading: true, isError: true, isRefreshing: true, onRefresh,
    summary: { total: 0, pending: 0, audit: 0, autoWaiting: 0, autoApproved: 0 },
    autoWaiting: [], onApproveWaiting: vi.fn(), onRejectWaiting: vi.fn(), onTakeOverWaiting: vi.fn(),
    selectedIndex: -1, onItemKeyDown: vi.fn(), registerItemRef: vi.fn(),
  }
  render(<InboxList {...props} />)
  fireEvent.pointerDown(screen.getByRole('button', { name: '更多操作' }), { button: 0, ctrlKey: false })
  const refresh = screen.getByRole('menuitem', { name: '刷新收件箱' })
  const retry = screen.getByRole('button', { name: '重试', hidden: true })
  expect(refresh).toBeEnabled()
  expect(retry).toBeEnabled()
  fireEvent.click(refresh)
  fireEvent.click(retry)
  expect(onRefresh).toHaveBeenCalledTimes(2)
})
