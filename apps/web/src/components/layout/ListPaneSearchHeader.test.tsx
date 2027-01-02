import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  LIST_PANE_HEADER_ICON_BUTTON_CLASS,
  ListPaneSearchHeader,
} from './ListPaneSearchHeader'

describe('ListPaneSearchHeader', () => {
  it('renders flush-left h-8 search input inside h-12 header with shortcut hint and right actions', () => {
    render(
      <ListPaneSearchHeader
        testId="sample-header"
        ariaLabel="示例工具栏"
        value=""
        onChange={vi.fn()}
        placeholder="搜索项目"
        shortcutHint="⌘K"
        actions={<button type="button" className={LIST_PANE_HEADER_ICON_BUTTON_CLASS} aria-label="新建">+</button>}
      />,
    )

    const root = screen.getByTestId('sample-header')
    expect(root).toHaveClass('h-12', 'border-b', 'bg-layout-list-header')
    expect(root).toHaveAttribute('aria-label', '示例工具栏')
    // Search wrapper must be the very first child (no stray left icon slot).
    const firstChild = root.firstElementChild
    expect(firstChild?.querySelector('input')).not.toBeNull()

    const input = screen.getByLabelText('搜索项目')
    expect(input).toHaveClass('h-8')
    expect(input.className).not.toContain('max-md:min-h-11')
    expect(screen.getByText('⌘K')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建' })).toBeInTheDocument()
  })

  it('clears value via clear button and Escape key, hiding shortcut hint while typing', () => {
    const onChange = vi.fn()
    render(
      <ListPaneSearchHeader
        value="hello"
        onChange={onChange}
        placeholder="搜索"
        clearLabel="清除搜索"
        shortcutHint="⌘K"
      />,
    )

    expect(screen.queryByText('⌘K')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(onChange).toHaveBeenCalledWith('')

    fireEvent.keyDown(screen.getByLabelText('搜索'), { key: 'Escape' })
    expect(onChange).toHaveBeenCalledTimes(2)
  })
})
