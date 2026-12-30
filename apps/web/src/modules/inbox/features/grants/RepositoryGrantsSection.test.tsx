import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPOSITORY_OPERATIONS, type RepositoryGrantStatus } from '../../domain/repository-grants'
import type { RepositoryGrantItem } from '../../data/repository-grants'
import { RepositoryGrantsPanel, type RepositoryGrantsPanelProps } from './RepositoryGrantsSection'

afterEach(cleanup)

const item = (id: string, title: string, statuses: [RepositoryGrantStatus, RepositoryGrantStatus, RepositoryGrantStatus] = ['off', 'off', 'off'], iri: string | null = `https://alice.example/.data/repositories/${id}.ttl`): RepositoryGrantItem => ({
  id, title, defaultBranch: 'main', iri,
  operations: REPOSITORY_OPERATIONS.map((operation, index) => ({ operation, state: { status: statuses[index], active: [] } })),
})

const render_ = (props: Partial<RepositoryGrantsPanelProps> = {}) => {
  const onToggle = vi.fn()
  const onRetry = vi.fn()
  render(<RepositoryGrantsPanel status="ready" items={[item('repo-a', 'xpod')]} pending={{}} errors={{}} onToggle={onToggle} onRetry={onRetry} {...props} />)
  return { onToggle, onRetry }
}

describe('RepositoryGrantsPanel', () => {
  it('shows three switches per repository and says what stays asked', () => {
    render_({ items: [item('repo-a', 'xpod', ['allowed', 'off', 'off'])] })
    const card = screen.getByRole('group', { name: 'xpod' })
    const switches = within(card).getAllByRole('switch')
    expect(switches.map((control) => control.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(within(card).getByText('读取')).toBeTruthy()
    expect(within(card).getByText('编辑')).toBeTruthy()
    expect(within(card).getByText('运行测试')).toBeTruthy()
    expect(screen.getByText(/始终会问：联网、安装依赖、git 写操作、仓库副本以外的读写/)).toBeTruthy()
    expect(screen.getByText(/每台电脑还有自己设的上限，这里看不到/)).toBeTruthy()
  })

  it('says the result both ways: not asked when on, asked each time when off', () => {
    render_({ items: [item('repo-a', 'xpod', ['allowed', 'off', 'off'])] })
    expect(screen.getByText('不再询问：在副本里查看文件')).toBeTruthy()
    expect(screen.getByText('每次询问：在副本里修改文件')).toBeTruthy()
    expect(screen.getByText('每次询问：运行项目自带的测试和类型检查')).toBeTruthy()
  })

  it('never states a device limit it cannot read', () => {
    render_()
    expect(screen.queryByText(/上限为|上限是/)).toBeNull()
  })

  it('asks the owner for the new position when a switch is pressed', () => {
    const { onToggle } = render_()
    fireEvent.click(screen.getByRole('switch', { name: '编辑 xpod' }))
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ operation: 'edit', on: true, item: expect.objectContaining({ id: 'repo-a' }) }))
  })

  it('turning an allowed switch off asks to switch it off', () => {
    const { onToggle } = render_({ items: [item('repo-a', 'xpod', ['allowed', 'off', 'off'])] })
    fireEvent.click(screen.getByRole('switch', { name: '读取 xpod' }))
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ operation: 'read', on: false }))
  })

  it('does not show a denied operation as allowed, and cannot be switched here', () => {
    const { onToggle } = render_({ items: [item('repo-a', 'xpod', ['denied', 'off', 'off'])] })
    const control = screen.getByRole('switch', { name: '读取 xpod' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    expect(control.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('你设成了不允许，仍会询问')).toBeTruthy()
    fireEvent.click(control)
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('does not show an assistant-only or mismatched grant as allowed', () => {
    render_({ items: [item('repo-a', 'xpod', ['agent-only', 'unmatched', 'off'])] })
    const switches = screen.getAllByRole('switch')
    expect(switches.map((control) => control.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(screen.getByText('只授权给了某个助手，仍会询问')).toBeTruthy()
    expect(screen.getByText('已有的授权不符合条件，仍会询问')).toBeTruthy()
    // The person can still give the general permission.
    expect(switches[0].hasAttribute('disabled')).toBe(false)
  })

  it('keeps the previous position and locks the switch while a write is pending', () => {
    render_({ pending: { 'repo-a:edit': false } })
    const control = screen.getByRole('switch', { name: '编辑 xpod' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    expect(control.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('正在保存…')).toBeTruthy()
  })

  it('tells a failed write apart and leaves the switch where the Pod says', () => {
    render_({ errors: { 'repo-a:test': 'HTTP 403' } })
    expect(screen.getByRole('alert').textContent).toContain('没能保存，开关保持原样')
    expect(screen.getByRole('alert').textContent).toContain('HTTP 403')
    expect(screen.getByRole('switch', { name: '运行测试 xpod' }).getAttribute('aria-checked')).toBe('false')
  })

  it('explains how to register a repository when there is none', () => {
    render_({ items: [] })
    expect(screen.getByText(/还没有登记仓库/)).toBeTruthy()
    expect(screen.getByText('xpod worker repo add .')).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('a failed read is not shown as no grants, and can be retried', () => {
    const { onRetry } = render_({ status: 'error', items: [] })
    expect(screen.getByRole('alert').textContent).toContain('没能读取仓库或授权')
    expect(screen.queryByText(/还没有登记仓库/)).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('shows neither the empty note nor switches while reading', () => {
    render_({ status: 'loading', items: [] })
    expect(screen.getByRole('status').textContent).toContain('正在读取')
    expect(screen.queryByText(/还没有登记仓库/)).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('disables a repository whose location could not be resolved', () => {
    render_({ items: [item('repo-a', 'xpod', ['off', 'off', 'off'], null)] })
    expect(screen.getByText(/没能确定这个仓库的位置/)).toBeTruthy()
    expect(screen.getAllByRole('switch').every((control) => control.hasAttribute('disabled'))).toBe(true)
  })

  it('keeps internal words out of the page', () => {
    render_({ items: [item('repo-a', 'xpod', ['denied', 'agent-only', 'unmatched'])], errors: { 'repo-a:read': '' } })
    expect(document.body.textContent).not.toMatch(/routine|IRI|grant|worker/i)
  })
})
