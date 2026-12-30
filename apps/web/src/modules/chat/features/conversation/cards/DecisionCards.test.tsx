import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { APPROVAL_URI, INPUT_URI, SIGN_IN_URI, approvalItem, inbox, inputItem, loginItem, resetInbox, signInItem } from './card-test-support'
import { ApprovalCard, InputCard, LoginCard } from './DecisionCards'

vi.mock('@/modules/inbox/collections', () => ({
  useInboxItems: () => ({ data: inbox.items, isLoading: inbox.isLoading }),
  useResolveInboxApproval: () => ({ mutateAsync: (input: unknown) => inbox.resolveApproval(input) }),
  useResolveInboxInputRequest: () => ({ mutateAsync: (input: unknown) => inbox.resolveInput(input) }),
}))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: null }) }))
vi.mock('@/providers/solid-session-context', () => ({ useSession: () => ({ session: { info: { webId: 'https://alice.example/profile/card#me' } } }) }))

beforeEach(() => resetInbox())

describe('approval card', () => {
  it('reads the request from the Pod and writes the decision back', async () => {
    resetInbox([approvalItem()])
    render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByText('发送周报给王芳？')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '批准这一次' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
    expect(inbox.resolveApproval.mock.calls[0][0]).toMatchObject({ decision: 'approved', approval: { id: '2026/10/16.ttl#ap1' } })
  })

  it('offers a grant, except to a device, which only takes the person\'s own answer', () => {
    const request = approvalItem()
    resetInbox([request])
    const { unmount } = render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByRole('checkbox')).toBeTruthy()
    unmount()
    resetInbox([{ ...request, approval: { ...request.approval, action: 'urn:xpod:acp:permission:edit' } as never }])
    render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByRole('button', { name: '批准这一次' })).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('rejects with the same resource write', async () => {
    resetInbox([approvalItem()])
    render(<ApprovalCard uri={APPROVAL_URI} />)
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
    expect(inbox.resolveApproval.mock.calls[0][0]).toMatchObject({ decision: 'rejected' })
  })

  it('keeps the card and offers a retry when the write fails', async () => {
    resetInbox([approvalItem()])
    inbox.resolveApproval = vi.fn(async () => { throw new Error('offline') })
    render(<ApprovalCard uri={APPROVAL_URI} />)
    fireEvent.click(screen.getByRole('button', { name: '批准这一次' }))
    expect((await screen.findByRole('alert')).textContent).toContain('没提交成功')
    expect(screen.getByRole('button', { name: '再试一次' })).toBeTruthy()
  })

  it('shows the outcome of a request decided elsewhere, without buttons', () => {
    resetInbox([approvalItem('approved')])
    render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByRole('status').textContent).toContain('已在收件箱批准')
    expect(screen.queryByRole('button', { name: '批准这一次' })).toBeNull()
  })

  it('says so when the resource cannot be read, and waits while it loads', () => {
    resetInbox([])
    const { unmount } = render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByText(/这个请求读不到了/u)).toBeTruthy()
    unmount()
    inbox.isLoading = true
    render(<ApprovalCard uri={APPROVAL_URI} />)
    expect(screen.getByText('正在读取…')).toBeTruthy()
  })
})

describe('input card', () => {
  it('sends a picked option back as the answer', async () => {
    resetInbox([inputItem()])
    render(<InputCard uri={INPUT_URI} />)
    fireEvent.click(screen.getByRole('radio', { name: '李明' }))
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(inbox.resolveInput).toHaveBeenCalledTimes(1))
    expect(inbox.resolveInput.mock.calls[0][0]).toMatchObject({ response: '李明', inputRequest: { id: '2026/10/16.ttl#in1' } })
  })

  it('needs an answer before 提交 and keeps the answer when the write fails', async () => {
    resetInbox([inputItem()])
    inbox.resolveInput = vi.fn(async () => { throw new Error('offline') })
    render(<InputCard uri={INPUT_URI} />)
    expect((screen.getByRole('button', { name: '提交' }) as HTMLButtonElement).disabled).toBe(true)
    const box = screen.getByLabelText('其他回答') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '赵六' } })
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    expect((await screen.findByRole('alert')).textContent).toContain('没提交成功')
    expect(box.value).toBe('赵六')
  })

  it('offers 重新问 for an expired request', () => {
    const onReask = vi.fn()
    resetInbox([inputItem('expired')])
    render(<InputCard uri={INPUT_URI} onReask={onReask} />)
    fireEvent.click(screen.getByRole('button', { name: '让助手重新问一次' }))
    expect(onReask).toHaveBeenCalledWith('周报发给谁？')
  })

  it('hides a secret answer behind a password field', () => {
    resetInbox([inputItem('pending', { inputRequest: { id: '2026/10/16.ttl#in1', status: 'pending', requestKind: 'secret' } as never })])
    render(<InputCard uri={INPUT_URI} />)
    expect(screen.getByLabelText('周报发给谁？').getAttribute('type')).toBe('password')
    expect(screen.getByText('不会出现在聊天记录里')).toBeTruthy()
  })
})

describe('login card', () => {
  it('opens the sign-in page and confirms by writing the request', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    resetInbox([loginItem()])
    render(<LoginCard uri="https://alice.example/.data/input-requests/2026/10/16.ttl#in2" />)
    fireEvent.click(screen.getByRole('button', { name: /去登录/u }))
    expect(open).toHaveBeenCalledWith('https://calendar.example/login', '_blank', 'noopener,noreferrer')
    fireEvent.click(screen.getByRole('button', { name: '我已登录' }))
    await waitFor(() => expect(inbox.resolveInput).toHaveBeenCalledTimes(1))
    expect(inbox.resolveInput.mock.calls[0][0]).toMatchObject({ response: '已登录' })
    open.mockRestore()
  })

  it('reports a failed confirmation and can be deferred', async () => {
    resetInbox([loginItem()])
    inbox.resolveInput = vi.fn(async () => { throw new Error('offline') })
    render(<LoginCard uri="https://alice.example/.data/input-requests/2026/10/16.ttl#in2" />)
    fireEvent.click(screen.getByRole('button', { name: '我已登录' }))
    expect((await screen.findByRole('alert')).textContent).toContain('没提交成功')
    fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    expect(screen.getByText(/稍后处理/u)).toBeTruthy()
  })
})

describe('agent sign-in card', () => {
  const codeBox = () => screen.getByLabelText('验证码') as HTMLInputElement

  it('hands the code back sealed, never as typed', async () => {
    resetInbox([signInItem()])
    render(<ApprovalCard uri={SIGN_IN_URI} />)
    const link = screen.getByRole('link', { name: /去登录 Claude/u })
    expect(link.getAttribute('href')).toBe('https://claude.com/cai/oauth/authorize?state=1')
    expect(link.getAttribute('rel')).toContain('noopener')
    // Single quiet host caption instead of redundant raw URL row.
    expect(screen.getByText(/claude\.com · 仅在官方页输入密码/)).toBeTruthy()
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '批准这一次' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(codeBox().getAttribute('placeholder')).toBe('粘贴登录页显示的验证码')
    fireEvent.change(codeBox(), { target: { value: ' secret-code#state ' } })
    fireEvent.click(screen.getByRole('button', { name: '提交验证码' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
    const input = inbox.resolveApproval.mock.calls[0][0] as { decision: string; reason: string }
    expect(input.decision).toBe('approved')
    expect(input.reason).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/u)
    expect(JSON.stringify(input)).not.toContain('secret-code')
  })

  it('shows the code to type on the page and sends nothing back', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const request = { ...signInItem().signIn!.request!, url: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345' }
    resetInbox([signInItem('pending', { signIn: { agentName: 'Codex', request } })])
    render(<LoginCard uri={SIGN_IN_URI} />)
    expect(screen.getByText('一次性设备码')).toBeTruthy()
    expect(screen.getByText('ABCD-12345')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    expect(await screen.findByRole('button', { name: '已复制' })).toBeTruthy()
    expect(writeText).toHaveBeenCalledWith('ABCD-12345')
    expect(screen.getByRole('link', { name: /去登录 Codex/u }).getAttribute('href')).toBe(request.url)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.getByText(/auth\.openai\.com · 仅在官方页输入密码/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '复制链接' }))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(request.url))
    fireEvent.click(screen.getByRole('button', { name: '登录好了' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
    expect(inbox.resolveApproval.mock.calls[0][0]).toMatchObject({ decision: 'approved', reason: undefined })
  })

  it('refuses something that is not a code, and keeps the code when the write fails', async () => {
    resetInbox([signInItem()])
    inbox.resolveApproval = vi.fn(async () => { throw new Error('offline') })
    render(<LoginCard uri={SIGN_IN_URI} />)
    fireEvent.change(codeBox(), { target: { value: 'two words' } })
    fireEvent.click(screen.getByRole('button', { name: '提交验证码' }))
    expect(screen.getByRole('alert').textContent).toContain('验证码里不能有空格')
    expect(inbox.resolveApproval).not.toHaveBeenCalled()
    fireEvent.change(codeBox(), { target: { value: 'code' } })
    fireEvent.click(screen.getByRole('button', { name: '提交验证码' }))
    expect((await screen.findByRole('alert')).textContent).toContain('没提交成功')
    expect(codeBox().value).toBe('code')
  })

  it('can be given up or put off', async () => {
    resetInbox([signInItem()])
    render(<LoginCard uri={SIGN_IN_URI} />)
    fireEvent.click(screen.getByRole('button', { name: '稍后' }))
    fireEvent.click(screen.getByRole('button', { name: /稍后处理/u }))
    fireEvent.click(screen.getByRole('button', { name: '不登录了' }))
    await waitFor(() => expect(inbox.resolveApproval).toHaveBeenCalledTimes(1))
    expect(inbox.resolveApproval.mock.calls[0][0]).toMatchObject({ decision: 'rejected' })
  })

  it('offers no page to open when the request cannot be read', () => {
    resetInbox([signInItem('pending', { signIn: { agentName: 'Claude', request: null } })])
    render(<LoginCard uri={SIGN_IN_URI} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: '不登录了' })).toBeTruthy()
  })

  it('says what happened without claiming the login finished', () => {
    resetInbox([signInItem('approved')])
    render(<ApprovalCard uri={SIGN_IN_URI} />)
    expect(screen.getByRole('status').textContent).toContain('已提交')
    expect(screen.getByRole('status').textContent).not.toContain('批准')
  })
})
