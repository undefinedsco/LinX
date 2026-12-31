import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { AssistantRuntimeProvider, ThreadPrimitive, useLocalRuntime } from '@assistant-ui/react'
import { Composer } from './Composer'
import { ComposerToolsContext, SLASH_COMMANDS } from './composer-tools'
import { ConversationProvider, type ConversationIdentity } from '../ConversationContext'
import { useWorkbenchDialogs } from '../workbench-dialogs'

const tools = { webSearch: false, setWebSearch: vi.fn(), imageGeneration: false, setImageGeneration: vi.fn() }

function Harness({
  toolOverrides,
  identity,
  composerProps,
}: {
  toolOverrides?: Partial<typeof tools>
  identity?: ConversationIdentity
  composerProps?: Parameters<typeof Composer>[0]
} = {}) {
  const runtime = useLocalRuntime({ run: async () => ({ content: [{ type: 'text', text: 'ok' }] }) })
  const body = (
    <ComposerToolsContext.Provider value={{ ...tools, ...toolOverrides }}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root><Composer {...composerProps} /></ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ComposerToolsContext.Provider>
  )
  return identity ? <ConversationProvider value={identity}>{body}</ConversationProvider> : body
}

const secretaryIdentity: ConversationIdentity = {
  chatId: '__secretary__',
  threadId: 'thread-1',
  threadUri: 'https://alice.example/.data/chat/__secretary__/index.ttl#thread-1',
  agentId: 'agents/__secretary__/',
  agentUri: null,
  agentName: 'LinX 助手',
  contactId: 'contact-1',
  isSecretary: true,
  isGroup: false,
  podBaseUrl: 'https://alice.example/',
  rememberedUrl: null,
  selfName: '我',
  hasConnectedRemoteHost: false,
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

  it('uses clean 发给电脑助手 relay slash labels without SuperAgent prefix', () => {
    const relayLabels = SLASH_COMMANDS.filter((command) => command.id.startsWith('relay-')).map((command) => command.label)
    expect(relayLabels).toEqual(['发给电脑助手 · 对话', '发给电脑助手 · 只读任务', '发给电脑助手 · 查看进度'])
    expect(SLASH_COMMANDS.some((command) => command.label.includes('SuperAgent'))).toBe(false)
  })

  it('hides 发给电脑助手 (/codex) slash commands unless a remote dev host is connected', () => {
    const { rerender } = render(<Harness identity={{ ...secretaryIdentity, hasConnectedRemoteHost: false }} />)
    const input = screen.getByLabelText('消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '/' } })
    expect(screen.queryByText('发给电脑助手 · 对话')).not.toBeInTheDocument()

    rerender(<Harness identity={{ ...secretaryIdentity, hasConnectedRemoteHost: true }} />)
    fireEvent.change(input, { target: { value: '/' } })
    expect(screen.getByText('发给电脑助手 · 对话', { selector: '[cmdk-item]' })).toBeInTheDocument()
  })

  it('collapses secondary tools behind the mobile + panel with labeled grid actions', () => {
    render(<Harness identity={{ ...secretaryIdentity, modelLabel: 'LinX Lite' }} />)
    expect(screen.getByLabelText('添加附件')).toHaveClass('max-md:hidden')
    expect(screen.getByLabelText('生成图片')).toHaveClass('max-md:hidden')
    expect(screen.getByLabelText('联网搜索')).toHaveClass('max-md:hidden')
    expect(screen.getByLabelText('快捷命令')).toHaveClass('max-md:hidden')

    const plusBtn = screen.getByLabelText('更多功能')
    expect(plusBtn).toHaveClass('md:hidden')
    expect(screen.queryByTestId('composer-plus-panel')).not.toBeInTheDocument()

    fireEvent.click(plusBtn)
    const panel = screen.getByTestId('composer-plus-panel')
    expect(panel).toHaveClass('md:hidden')
    expect(within(panel).getByRole('button', { name: '附件' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: '联网搜索' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: '快捷命令' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: '语音对话' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /切换模型，当前 LinX Lite/ })).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: '生成图片' }))
    expect(tools.setImageGeneration).toHaveBeenCalledWith(true)
    expect(screen.queryByTestId('composer-plus-panel')).not.toBeInTheDocument()
  })

  it('uses the updated default composer placeholder while preserving disabled, imageGeneration, and explicit overrides', () => {
    const { rerender } = render(<Harness />)
    const input = screen.getByLabelText('消息')
    expect(input).toHaveAttribute('placeholder', '随时提问，@ 提及，/ 执行操作')
    expect(input).toHaveClass(
      'text-base',
      'placeholder:text-[13px]',
      'md:placeholder:text-sm',
      'placeholder:truncate',
      'placeholder:whitespace-nowrap',
    )

    rerender(<Harness composerProps={{ placeholder: '自定义占位提示' }} />)
    expect(screen.getByLabelText('消息')).toHaveAttribute('placeholder', '自定义占位提示')

    rerender(<Harness toolOverrides={{ imageGeneration: true }} />)
    expect(screen.getByLabelText('消息')).toHaveAttribute('placeholder', '描述想要的图片')

    rerender(<Harness composerProps={{ disabled: true, disabledReason: '暂不可用' }} />)
    expect(screen.getByLabelText('消息')).toHaveAttribute('placeholder', '暂不可用')
  })

  it('swaps mobile + button for 发送 while typing and hides desktop box clutter', () => {
    render(<Harness />)
    const input = screen.getByLabelText('消息')
    expect(screen.getByLabelText('更多功能')).toBeInTheDocument()
    expect(screen.getByLabelText('发送')).toHaveClass('max-md:hidden')

    fireEvent.change(input, { target: { value: '你好' } })
    expect(screen.queryByLabelText('更多功能')).not.toBeInTheDocument()
    expect(screen.getByLabelText('发送')).not.toHaveClass('max-md:hidden')
  })

  it('renders WeChat single-row mobile input bar and flat borderless desktop composer', () => {
    render(<Harness />)
    const input = screen.getByLabelText('消息')
    const root = input.closest('form')
    expect(root).not.toBeNull()
    expect(root).toHaveClass('border-t', 'bg-muted/30', 'md:bg-background')
    expect(input).toHaveClass('rounded-md', 'border', 'max-md:bg-background', 'md:border-0', 'md:bg-transparent')
    // Must not carry bare `bg-background` so desktop `.bg-background` border query hits root `<form>`.
    expect(input.className.split(/\s+/u)).not.toContain('bg-background')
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

  it('shows active tool dismiss pills on mobile when imageGeneration or webSearch is enabled', () => {
    const { rerender } = render(<Harness toolOverrides={{ imageGeneration: true }} />)
    fireEvent.click(screen.getByLabelText('关闭生成图片'))
    expect(tools.setImageGeneration).toHaveBeenCalledWith(false)

    rerender(<Harness toolOverrides={{ webSearch: true }} />)
    fireEvent.click(screen.getByLabelText('关闭联网搜索'))
    expect(tools.setWebSearch).toHaveBeenCalledWith(false)
  })

  it('renders host-harness model as read-only and hides model switcher in mobile + drawer', () => {
    render(
      <Harness
        identity={{
          ...secretaryIdentity,
          isSecretary: false,
          isHostHarness: true,
          modelLabel: 'gpt-5.4',
        }}
      />,
    )
    expect(screen.getByTestId('composer-model-label')).toHaveTextContent('gpt-5.4')
    expect(screen.queryByRole('button', { name: /切换模型/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('更多功能'))
    const panel = screen.getByTestId('composer-plus-panel')
    expect(within(panel).queryByRole('button', { name: /切换模型/ })).not.toBeInTheDocument()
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
