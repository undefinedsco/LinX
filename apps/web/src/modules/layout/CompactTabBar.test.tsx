import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import * as microAppRegistry from './micro-app-registry'
import { CompactTabBar, compactTabFor } from './CompactTabBar'

describe('CompactTabBar', () => {
  it('shows the unified 4-tab mobile navigation: 对话 / 文件 / 收件箱 / 我', () => {
    render(<CompactTabBar activeId="chat" onNavigate={vi.fn()} />)

    const names = screen.getAllByRole('button').map((button) => button.textContent)
    expect(names).toEqual(['对话', '文件', '收件箱', '我'])
  })

  it('preloads the files workspace chunk on pointer/mouse intent', () => {
    const preloadSpy = vi.spyOn(microAppRegistry, 'preloadMicroApp').mockImplementation(() => undefined)
    try {
      render(<CompactTabBar activeId="chat" onNavigate={vi.fn()} />)

      const filesButton = screen.getByRole('button', { name: '文件' })
      fireEvent.pointerDown(filesButton)
      fireEvent.mouseEnter(filesButton)

      expect(preloadSpy).toHaveBeenCalledWith('files')
    } finally {
      preloadSpy.mockRestore()
    }
  })

  it('maps primary mobile tabs and leaves secondary routes unselected', () => {
    expect(compactTabFor('chat')).toBe('chat')
    expect(compactTabFor('files')).toBe('files')
    expect(compactTabFor('inbox')).toBe('inbox')
    expect(compactTabFor('me')).toBe('me')
    for (const id of ['overview', 'projects', 'contacts', 'profile', 'favorites', 'settings', 'model-services'] as const) {
      expect(compactTabFor(id as any)).toBeNull()
    }
  })

  it('displays the pending inbox badge on the 收件箱 tab and navigates on press', () => {
    const onNavigate = vi.fn()
    render(<CompactTabBar activeId="chat" onNavigate={onNavigate} inboxPendingCount={3} />)

    const badge = screen.getByTestId('compact-inbox-badge')
    expect(badge).toHaveTextContent('3')
    expect(badge.className).toContain('bg-destructive')
    expect(badge.className).toContain('text-destructive-foreground')
    const inboxButton = screen.getByRole('button', { name: '收件箱，3 项待处理' })
    fireEvent.click(inboxButton)
    expect(onNavigate).toHaveBeenCalledWith('inbox')
  })

  it('caps large inbox badge counts at 99+', () => {
    render(<CompactTabBar activeId="inbox" onNavigate={vi.fn()} inboxPendingCount={128} />)

    expect(screen.getByTestId('compact-inbox-badge')).toHaveTextContent('99+')
    expect(screen.getByRole('button', { name: '收件箱，128 项待处理' })).toHaveAttribute('aria-current', 'page')
  })
})
