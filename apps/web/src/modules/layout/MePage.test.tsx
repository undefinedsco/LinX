import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockNavigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mockNavigate }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: { name: '林舟', note: '周末在书店做读书会' } }),
}))
vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({
    session: { info: { webId: 'https://id.undefineds.co/linzhou/profile/card#me' }, fetch: vi.fn() },
  }),
}))
vi.mock('@/providers/solid-database-provider', () => ({ useSolidDatabase: () => ({ db: {} }) }))

const spaceState = vi.hoisted(() => ({
  attention: null as null | { message: string; action?: { id: string; label: string } },
}))
vi.mock('@/modules/profile/useSpaceStatus', () => ({
  useSpaceStatus: () => ({ attention: spaceState.attention }),
}))

const switchAccount = vi.hoisted(() => vi.fn())
vi.mock('@/modules/login/login-utils', () => ({ requestSwitchAccount: switchAccount }))

vi.mock('@/modules/profile/ProfileEditorPage', () => ({
  ProfileEditorPage: ({ hideBackButton }: { hideBackButton?: boolean }) => (
    <div data-testid="profile-editor-mock" data-hide-back-button={String(Boolean(hideBackButton))} />
  ),
}))

import { useSettingsStore } from '@/modules/settings/app/store'
import { MeContentPane, MeListPane, MePage } from './MePage'
import { useShellStore } from './shell-store'

describe('MePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spaceState.attention = null
    useSettingsStore.setState({ selectedSection: 'about', compactLevel: 'section' })
    useShellStore.setState({ signOutOpen: false })
  })

  it('shows unified header, identity, and 项目 / 联系人 / 收藏 / 设置 / account actions, with no 我的 AI', () => {
    render(<MePage theme="light" compactNavigation={<button type="button">更多</button>} />)

    expect(screen.getByRole('heading', { level: 1, name: '我' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '更多' })).toBeInTheDocument()
    expect(screen.getByText('林舟')).toBeInTheDocument()
    expect(screen.getByText('linzhou@undefineds.co')).toBeInTheDocument()
    for (const name of ['项目', '联系人', '收藏', '设置', '切换账号', '退出登录']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(screen.getAllByRole('separator')).toHaveLength(2)
    expect(screen.queryByText('我的 AI')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the editor from the identity row', () => {
    render(<MePage theme="light" />)

    fireEvent.click(screen.getByText('林舟'))
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'profile' } })
  })

  it('opens 设置 on its section list', () => {
    render(<MePage theme="light" />)

    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    expect(useSettingsStore.getState().compactLevel).toBe('list')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'settings' } })
  })

  it('asks the shell to confirm sign out', () => {
    render(<MePage theme="light" />)

    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    expect(useShellStore.getState().signOutOpen).toBe(true)
  })

  it('adds one row with one action when the space has a problem', () => {
    spaceState.attention = { message: '本机空间没有启动', action: { id: 'open-local-service', label: '启动' } }
    render(<MePage theme="light" />)

    expect(screen.getByRole('status')).toHaveTextContent('本机空间没有启动')
    fireEvent.click(screen.getByRole('button', { name: '启动' }))
    expect(useSettingsStore.getState().selectedSection).toBe('runtime')
  })
})

describe('MeListPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spaceState.attention = null
    useSettingsStore.setState({ selectedSection: 'about', compactLevel: 'section' })
    useShellStore.setState({ signOutOpen: false })
  })

  it('matches SettingsListPane structure with 个人资料 selected and no duplicate rail tabs', () => {
    render(<MeListPane theme="light" />)

    expect(screen.getByRole('heading', { level: 2, name: '我' })).toBeInTheDocument()
    expect(screen.getByText('林舟')).toBeInTheDocument()
    expect(screen.getByText('linzhou@undefineds.co')).toBeInTheDocument()

    const profileItem = screen.getByRole('button', { name: '个人资料' })
    expect(profileItem).toHaveAttribute('aria-current', 'page')
    expect(profileItem).toHaveAttribute('data-selected', 'true')

    expect(screen.getByText('账号')).toBeInTheDocument()
    for (const name of ['设置', '切换账号', '退出登录']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    for (const duplicated of ['项目', '联系人', '收藏', '我的 AI']) {
      expect(screen.queryByRole('button', { name: duplicated })).toBeNull()
    }
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('wires account actions and optional space attention row', () => {
    spaceState.attention = { message: '没有网络', action: { id: 'open-space-settings', label: '查看' } }
    render(<MeListPane theme="light" />)

    expect(screen.getByRole('status')).toHaveTextContent('没有网络')
    fireEvent.click(screen.getByRole('button', { name: '查看' }))
    expect(useSettingsStore.getState().selectedSection).toBe('space')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/$microAppId', params: { microAppId: 'settings' } })

    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    expect(useSettingsStore.getState().compactLevel).toBe('list')

    fireEvent.click(screen.getByRole('button', { name: '切换账号' }))
    expect(switchAccount).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    expect(useShellStore.getState().signOutOpen).toBe(true)
  })
})

describe('MeContentPane', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    spaceState.attention = null
  })

  it('embeds ProfileEditorPage without a back button on desktop', () => {
    render(<MeContentPane theme="light" />)

    const editor = screen.getByTestId('profile-editor-mock')
    expect(editor).toHaveAttribute('data-hide-back-button', 'true')
    expect(screen.queryByRole('heading', { level: 1, name: '我' })).toBeNull()
  })

  it('renders compact MePage when compact is true', () => {
    render(<MeContentPane theme="light" compact compactNavigation={<button type="button">操作</button>} />)

    expect(screen.queryByTestId('profile-editor-mock')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '我' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '操作' })).toBeInTheDocument()
  })
})
