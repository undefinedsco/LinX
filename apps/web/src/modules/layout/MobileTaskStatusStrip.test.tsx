import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MobileTaskStatusStrip } from './MobileTaskStatusStrip'

const mockRunningCount = vi.hoisted(() => ({ value: 0 }))

vi.mock('./use-running-task-count', () => ({
  useRunningTaskCount: () => mockRunningCount.value,
}))

describe('MobileTaskStatusStrip', () => {
  it('stays completely hidden when there are no running tasks or pending approvals', () => {
    mockRunningCount.value = 0
    const { container } = render(
      <MobileTaskStatusStrip pendingInboxCount={0} onOpenInbox={vi.fn()} onOpenTasks={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('shows pending approval count and routes to Inbox on tap', () => {
    mockRunningCount.value = 2
    const onOpenInbox = vi.fn()
    render(
      <MobileTaskStatusStrip pendingInboxCount={1} onOpenInbox={onOpenInbox} onOpenTasks={vi.fn()} />,
    )

    expect(screen.getByTestId('mobile-task-status-strip')).toHaveTextContent('后台有 2 个任务进行中 · 1 项等你拍板')
    fireEvent.click(screen.getByRole('button', { name: '去收件箱' }))
    expect(onOpenInbox).toHaveBeenCalledTimes(1)
  })

  it('routes to runtime status when only background tasks are running', () => {
    mockRunningCount.value = 3
    const onOpenTasks = vi.fn()
    render(
      <MobileTaskStatusStrip pendingInboxCount={0} onOpenInbox={vi.fn()} onOpenTasks={onOpenTasks} />,
    )

    expect(screen.getByTestId('mobile-task-status-strip')).toHaveTextContent('后台有 3 个任务进行中')
    fireEvent.click(screen.getByRole('button', { name: '查看运行状态' }))
    expect(onOpenTasks).toHaveBeenCalledTimes(1)
  })
})
