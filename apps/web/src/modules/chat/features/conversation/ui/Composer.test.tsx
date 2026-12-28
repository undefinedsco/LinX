import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AssistantRuntimeProvider, ThreadPrimitive, useLocalRuntime } from '@assistant-ui/react'
import { Composer } from './Composer'
import { ComposerToolsContext, SLASH_COMMANDS } from './composer-tools'
import { useWorkbenchDialogs } from '../workbench-dialogs'

const tools = { webSearch: false, setWebSearch: vi.fn(), imageGeneration: false, setImageGeneration: vi.fn() }

function Harness({ toolOverrides }: { toolOverrides?: Partial<typeof tools> } = {}) {
  const runtime = useLocalRuntime({ run: async () => ({ content: [{ type: 'text', text: 'ok' }] }) })
  return (
    <ComposerToolsContext.Provider value={{ ...tools, ...toolOverrides }}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root><Composer /></ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ComposerToolsContext.Provider>
  )
}

describe('Composer tools', () => {
  beforeEach(() => {
    // cmdk needs these in jsdom.
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
    Element.prototype.scrollIntoView ??= () => undefined
    vi.clearAllMocks()
    useWorkbenchDialogs.getState().close()
  })

  it('toggles 生成图片 and opens 截图记录 / 语音对话', () => {
    render(<Harness />)
    fireEvent.click(screen.getByLabelText('生成图片'))
    expect(tools.setImageGeneration).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByLabelText('截图记录'))
    expect(useWorkbenchDialogs.getState().active).toBe('capture')
    fireEvent.click(screen.getByLabelText('语音对话'))
    expect(useWorkbenchDialogs.getState().active).toBe('voice')
  })

  it('shows full persistent active chip labels and clean tooltips for 生成图片 and 联网搜索', () => {
    const { rerender } = render(<Harness toolOverrides={{ imageGeneration: true }} />)
    const imageBtn = screen.getByLabelText('生成图片')
    expect(imageBtn.textContent).toContain('生成图片')
    expect(imageBtn.getAttribute('title')).not.toContain('只用于下一条消息')

    rerender(<Harness toolOverrides={{ webSearch: true }} />)
    const searchBtn = screen.getByLabelText('联网搜索')
    expect(searchBtn.textContent).toContain('联网搜索')
    expect(searchBtn.getAttribute('title')).not.toContain('只用于下一条消息')
  })

  it('uses clean 远程设备 relay slash labels without SuperAgent prefix', () => {
    const relayLabels = SLASH_COMMANDS.filter((command) => command.id.startsWith('relay-')).map((command) => command.label)
    expect(relayLabels).toEqual(['远程设备 · 对话', '远程设备 · 只读任务', '远程设备 · 查看进度'])
    expect(SLASH_COMMANDS.some((command) => command.label.includes('SuperAgent'))).toBe(false)
  })

  it('opens the / menu, filters it, and runs a command on Enter', () => {
    render(<Harness />)
    const input = screen.getByLabelText('消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '/' } })
    expect(screen.getByText('生成图片', { selector: '[cmdk-item]' })).toBeInTheDocument()
    expect(screen.getByText('分享这段聊天')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '/分享' } })
    expect(screen.queryByText('生成图片', { selector: '[cmdk-item]' })).not.toBeInTheDocument()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useWorkbenchDialogs.getState().active).toBe('share')
    expect(input.value).toBe('')
  })

  it('picks 生成图片 from the menu by click', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '/图片' } })
    fireEvent.click(screen.getByText('生成图片', { selector: '[cmdk-item]' }))
    expect(tools.setImageGeneration).toHaveBeenCalledWith(true)
  })

  it('toggles the / command menu via the 1-tap 快捷命令 toolbar button', () => {
    render(<Harness />)
    const button = screen.getByLabelText('快捷命令')
    fireEvent.click(button)
    expect(screen.getByText('生成图片', { selector: '[cmdk-item]' })).toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.queryByText('生成图片', { selector: '[cmdk-item]' })).not.toBeInTheDocument()
  })

  it('renders a WeChat-style top divider and subtle input box border', () => {
    render(<Harness />)
    const input = screen.getByLabelText('消息')
    const root = input.closest('form')
    expect(root).not.toBeNull()
    expect(root).toHaveClass('border-t')
    expect(input).toHaveClass('rounded-lg', 'border')
  })
})

describe('Composer / menu 项目记忆', () => {
  it('hides 项目记忆 when the chat has no workspace', () => {
    render(<Harness />)
    fireEvent.change(screen.getByLabelText('消息'), { target: { value: '/' } })
    expect(screen.getByText('查看附件')).toBeTruthy()
    expect(screen.queryByText('项目记忆')).toBeNull()
  })
})
