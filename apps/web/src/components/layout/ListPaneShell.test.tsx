import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { CompactMoreMenuExtrasProvider, useCompactMoreMenuExtras } from './compact-more-menu-extras'
import { ListPaneShell } from './ListPaneShell'

function MockCompactMenu() {
  const { extras } = useCompactMoreMenuExtras()
  return (
    <div data-testid="mock-compact-menu" data-active={extras?.active ? 'true' : 'false'}>
      {extras?.content}
    </div>
  )
}

describe('ListPaneShell', () => {
  it('renders unified top bar with flush-left search, primary action, trailing ⋯ menu, subHeader, body, and footer', async () => {
    const onSort = vi.fn()
    render(
      <ListPaneShell
        testId="pane-shell"
        headerTestId="pane-header"
        searchValue=""
        onSearchChange={vi.fn()}
        searchPlaceholder="搜索文件"
        primaryAction={<button type="button" aria-label="添加">+</button>}
        moreMenuLabel="筛选和排序"
        moreMenuActive
        moreMenuContent={(
          <DropdownMenuItem onSelect={onSort}>按名称排序</DropdownMenuItem>
        )}
        subHeader={<div data-testid="pane-subheader">面包屑</div>}
        footer={<div data-testid="pane-footer">弹窗</div>}
      >
        <div data-testid="pane-body">内容</div>
      </ListPaneShell>,
    )

    const header = screen.getByTestId('pane-header')
    expect(header.firstElementChild?.querySelector('input')).not.toBeNull()
    const addBtn = screen.getByRole('button', { name: '添加' })
    const moreBtn = screen.getByRole('button', { name: '筛选和排序' })
    // Order: + then ⋯
    expect(addBtn.compareDocumentPosition(moreBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(moreBtn.className).toContain('bg-primary/10')

    fireEvent.pointerDown(moreBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: '按名称排序' }))
    expect(onSort).toHaveBeenCalledTimes(1)

    expect(screen.getByTestId('pane-subheader')).toBeInTheDocument()
    expect(screen.getByTestId('pane-body')).toBeInTheDocument()
    expect(screen.getByTestId('pane-footer')).toBeInTheDocument()
  })

  it('merges pane moreMenuContent into the single CompactMoreMenu provider on compact viewports (no duplicate ⋯)', () => {
    render(
      <CompactMoreMenuExtrasProvider>
        <ListPaneShell
          headerTestId="pane-header"
          searchValue=""
          onSearchChange={vi.fn()}
          compact
          compactNavigation={<MockCompactMenu />}
          moreMenuLabel="筛选对话"
          moreMenuActive
          moreMenuContent={<div data-testid="injected-filter-item">只看未读</div>}
        >
          <div>list</div>
        </ListPaneShell>
      </CompactMoreMenuExtrasProvider>,
    )

    // No duplicate local ⋯ trigger button should be rendered!
    expect(screen.queryByRole('button', { name: '筛选对话' })).not.toBeInTheDocument()
    expect(screen.getByTestId('mock-compact-menu')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('injected-filter-item')).toBeInTheDocument()
  })
})
