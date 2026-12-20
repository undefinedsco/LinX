import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAskLinx } from '@/lib/ask-linx'
import { MarkdownDispatchSurface, extractMarkdownSections } from './MarkdownDispatchSurface'

const mockNavigate = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
}))

describe('MarkdownDispatchSurface', () => {
  beforeEach(() => {
    mockNavigate.mockReset()
    useAskLinx.setState({ pending: null, listeners: 1 })
  })

  it('extracts markdown headings and excerpts for 1-tap mobile section selection', () => {
    const sections = extractMarkdownSections(
      '# 跨项目蓝图\n总目标说明\n## 1. 移动端 PWA\n实现 100dvh 与右滑审批\n### 子项\n细节内容',
    )
    expect(sections).toHaveLength(3)
    expect(sections[1].heading).toBe('1. 移动端 PWA')
    expect(sections[1].excerpt).toContain('实现 100dvh 与右滑审批')
  })

  it('dispatches a tapped section to the assistant with sourceUri and quote locator, then navigates to /chat', () => {
    render(
      <MarkdownDispatchSurface
        fileUri="https://alice.example/docs/product-blueprint.md"
        fileName="product-blueprint.md"
        markdownText={'## 1. 移动端 PWA\n补齐 manifest 与纯血鸿蒙视口适配'}
      >
        <p>补齐 manifest 与纯血鸿蒙视口适配</p>
      </MarkdownDispatchSurface>,
    )

    fireEvent.click(screen.getByRole('button', { name: '1. 移动端 PWA' }))
    expect(screen.getByTestId('markdown-dispatch-bar')).toBeInTheDocument()

    expect(screen.getByRole('button', { name: '问助手' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '交给助手推进这段' }))

    const pending = useAskLinx.getState().pending
    expect(pending).not.toBeNull()
    expect(pending?.sourceUri).toBe('https://alice.example/docs/product-blueprint.md')
    expect(pending?.title).toBe('product-blueprint.md')
    expect(pending?.locator).toEqual({ quote: '1. 移动端 PWA\n补齐 manifest 与纯血鸿蒙视口适配' })
    expect(pending?.text).toContain('product-blueprint.md')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'chat' } })
  })
})
