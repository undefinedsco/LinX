import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { InboxDetail, type InboxDetailProps } from '../../ui/InboxDetail'
import type { InboxItem } from '../../domain/inbox-item'

function makeApprovalItem(overrides: Partial<NonNullable<InboxItem['approval']>> = {}): InboxItem {
  return {
    id: 'approval-1',
    kind: 'approval',
    category: 'approval',
    title: '推送分支到远端',
    description: '将 explore_xpod_codebase 推送到 origin',
    status: 'pending',
    timestamp: Date.now(),
    approval: {
      id: 'approval-1',
      session: 'session-1',
      toolName: 'git_push',
      toolCallId: 'call-1',
      action: 'git_push',
      risk: 'high',
      status: 'pending',
      target: 'https://pod.example/repos/linx',
      ...overrides,
    } as NonNullable<InboxItem['approval']>,
  }
}

function makeProps(overrides: Partial<InboxDetailProps> = {}): InboxDetailProps {
  return {
    selectedItem: makeApprovalItem(),
    reason: '',
    setReason: vi.fn(),
    isPendingApproval: true,
    isPendingAuthRequired: false,
    isResolvedAuthRequired: false,
    isMutating: false,
    approvalMeta: { createdAt: '2026-12-14 00:50', resolvedAt: '—' },
    auditPresentation: null,
    auditTime: null,
    statusLabel: '待批准',
    error: null,
    handleResolve: vi.fn(),
    impactLabel: '对外发送',
    handleOpenConversation: vi.fn(),
    formatAuditActorRole: (r) => r ?? '—',
    ...overrides,
  }
}

describe('InboxDetail mobile high-risk Slide-to-Approve', () => {
  it('renders SlideToApprove on compact mobile viewports for high-risk approvals', () => {
    const handleResolve = vi.fn()
    render(<InboxDetail {...makeProps({ compact: true, handleResolve })} />)

    expect(screen.getByTestId('slide-to-approve')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '批准这一次' })).not.toBeInTheDocument()
    expect(screen.getByText('此操作无法撤销（对外发送），向右滑动确认')).toBeInTheDocument()
    expect(screen.getByText('等你批准')).toBeInTheDocument()
    expect(screen.getByText('影响程度')).toBeInTheDocument()
    expect(screen.getByText('高 · 对外发送')).toBeInTheDocument()
    const details = screen.getByText('详细信息').closest('details')
    expect(details).not.toBeNull()
    expect(details).not.toHaveAttribute('open')
    expect(details).toContainElement(screen.getByText('git_push'))
    expect(details).toContainElement(screen.getByText('high'))

    // Keyboard confirmation triggers approval
    fireEvent.keyDown(screen.getByTestId('slide-to-approve'), { key: 'Enter' })
    expect(handleResolve).toHaveBeenCalledWith('approved')
  })

  it('keeps 1-tap approval button on desktop or for ordinary low-risk approvals on mobile', () => {
    const { rerender } = render(<InboxDetail {...makeProps({ compact: false })} />)
    expect(screen.queryByTestId('slide-to-approve')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '批准这一次' })).toBeInTheDocument()

    rerender(
      <InboxDetail
        {...makeProps({
          compact: true,
          impactLabel: null,
          selectedItem: makeApprovalItem({ risk: 'low', action: 'edit_file', toolName: 'edit_file' }),
        })}
      />,
    )
    expect(screen.queryByTestId('slide-to-approve')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '批准这一次' })).toBeInTheDocument()
  })

  it('shows decision source badges for auto-approved and human-approved items', () => {
    const { rerender } = render(
      <InboxDetail
        {...makeProps({
          compact: true,
          isPendingApproval: false,
          selectedItem: makeApprovalItem({ status: 'approved' }),
          autoDetail: {
            kind: 'approved',
            confidenceLabel: '高把握',
            grantTitle: '只读查询',
            grantDate: '今天',
            grantRevoked: false,
            decidedAt: '刚刚',
            reviewed: false,
            canRevoke: true,
          },
        })}
      />,
    )
    expect(screen.getByTestId('inbox-decision-source-badge')).toHaveTextContent('按你习惯代放行')

    rerender(
      <InboxDetail
        {...makeProps({
          compact: true,
          isPendingApproval: false,
          autoDetail: null,
          selectedItem: makeApprovalItem({ status: 'approved' }),
        })}
      />,
    )
    expect(screen.getByTestId('inbox-decision-source-badge')).toHaveTextContent('你已批准')
  })
})
