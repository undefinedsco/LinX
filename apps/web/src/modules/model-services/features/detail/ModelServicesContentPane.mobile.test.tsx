import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockController = vi.hoisted(() => ({
  selectedSection: 'provider',
  selectedProvider: 'openai',
  selectedCredentialId: undefined as string | undefined,
}))

vi.mock('../../xpod/ModelServicesProvider', () => ({
  useMountedModelServices: () => ({
    slots: {
      listHeader: <div>提供商搜索</div>,
      list: (
        <div>
          <button type="button">OpenAI</button>
          <button type="button">DeepSeek</button>
        </div>
      ),
      mainHeader: <div>DeepSeek 配置</div>,
      main: <div>API Key 设置表单</div>,
    },
    controller: mockController,
  }),
}))

import { useShellStore } from '@/modules/layout/shell-store'
import { ModelServicesContentPane } from './ModelServicesContentPane'

describe('ModelServicesContentPane mobile navigation', () => {
  beforeEach(() => {
    mockController.selectedSection = 'provider'
    mockController.selectedProvider = 'openai'
    mockController.selectedCredentialId = undefined
    useShellStore.setState({ compactDetailActive: false })
  })

  it('renders only slots.main on desktop', () => {
    render(<ModelServicesContentPane theme="light" compact={false} />)
    expect(screen.getByText('API Key 设置表单')).toBeInTheDocument()
    expect(screen.queryByTestId('model-services-mobile-list')).not.toBeInTheDocument()
  })

  it('shows provider list first on compact mobile and switches cleanly to detail and back', () => {
    const { unmount } = render(
      <ModelServicesContentPane
        theme="light"
        compact
        compactNavigation={<button type="button">更多</button>}
      />,
    )

    expect(screen.getByTestId('model-services-mobile-list')).toBeInTheDocument()
    expect(screen.getByText('模型连接')).toBeInTheDocument()
    expect(screen.getByText('提供商搜索')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '详情' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'DeepSeek' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '更多' })).toBeInTheDocument()
    expect(useShellStore.getState().compactDetailActive).toBe(false)

    // Tapping a provider enters detail view
    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }))
    expect(screen.getByTestId('model-services-mobile-detail')).toBeInTheDocument()
    expect(screen.getByText('DeepSeek 配置')).toBeInTheDocument()
    expect(screen.getByText('API Key 设置表单')).toBeInTheDocument()
    expect(useShellStore.getState().compactDetailActive).toBe(true)

    // Tapping back returns to provider list
    fireEvent.click(screen.getByRole('button', { name: '返回模型提供商列表' }))
    expect(screen.getByTestId('model-services-mobile-list')).toBeInTheDocument()
    expect(useShellStore.getState().compactDetailActive).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }))
    expect(useShellStore.getState().compactDetailActive).toBe(true)
    unmount()
    expect(useShellStore.getState().compactDetailActive).toBe(false)
  })
})
