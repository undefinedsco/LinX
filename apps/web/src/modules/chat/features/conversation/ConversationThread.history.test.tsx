import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
vi.mock('../../store', () => ({ useChatStore: (select: (state: unknown) => unknown) => select({ messageAnchorId: null, clearMessageAnchor: () => undefined, requestExecutionConditions: () => undefined }) }))
vi.mock('./cards/TailDecisions', () => ({ TailDecisions: () => null }))
vi.mock('./ui/Messages', () => ({ UserMessage: () => null, AssistantMessage: () => null, SystemMessage: () => null }))
vi.mock('../../collections', () => ({ useThreadList: () => ({ data: [] }), LINX_DEFAULT_SECRETARY: { chatId: 'linx-chat' } }))
import { ConversationThread } from './ConversationThread'
const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
const pageState = { hasOlder: true, isLoadingOlder: false, error: null as string | null, isLatestVerified: true, uncertainMirrors: false }
const loadOlder = vi.fn(async () => undefined)
const history = { subscribe: () => () => undefined, getHistoryPageState: () => pageState, loadOlder, retryHistory: vi.fn() }
function Harness() {
  const runtime = useLocalRuntime({ run })
  return <AssistantRuntimeProvider runtime={runtime}><ConversationThread chatId="chat" threadId="thread" sendDisabled={false} pendingComposerDraft={null} onComposerDraftApplied={() => undefined} historyPagination={history} /></AssistantRuntimeProvider>
}
describe('host history viewport', () => {
  beforeEach(() => { loadOlder.mockClear(); run.mockClear(); pageState.hasOlder = true; pageState.isLoadingOlder = false; pageState.error = null; pageState.uncertainMirrors = false; globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never; Element.prototype.scrollTo ??= (() => undefined) as never })
  it('does not request older pages on mount or programmatic scroll, only on explicit upward intent', () => {
    render(<Harness />)
    const viewport = screen.getByTestId('history-viewport')
    fireEvent.scroll(viewport)
    expect(loadOlder).not.toHaveBeenCalled()
    fireEvent.wheel(viewport, { deltaY: -40 })
    expect(loadOlder).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })
  it('offers an accessible manual older-page action, without sending a message', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '加载更早消息' }))
    expect(loadOlder).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })
  it('shows the uncertain-mirror notice without disabling the composer', () => {
    pageState.uncertainMirrors = true
    render(<Harness />)
    const notice = screen.getByText('部分旧记录缺少消息标识，可能重复')
    expect(notice).toBeInTheDocument()
    expect(screen.getByTestId('history-viewport').contains(notice)).toBe(false)
    expect(notice).toHaveClass('absolute')
    expect(screen.getByLabelText('消息')).not.toBeDisabled()
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps the top control area stable when the last earlier page is reached', () => {
    const view = render(<Harness />)
    expect(screen.getByTestId('host-history-top')).toHaveClass('h-9')
    pageState.hasOlder = false
    view.rerender(<Harness />)
    expect(screen.getByTestId('host-history-top')).toHaveClass('h-9')
    expect(screen.getByText('暂无更早消息')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '加载更早消息' })).not.toBeInTheDocument()
  })

})
