/**
 * Chat Layout Configuration Hook
 * 
 * 提供 Chat 模块的布局配置，用于 PrimaryLayout:
 * - 主标题和副标题
 * - 顶部操作按钮
 * - 右侧边栏
 */

import { useMemo } from 'react'
import { useChatStore } from '../store'
import {
  LINX_DEFAULT_SECRETARY,
  isLinxDefaultSecretaryChat,
  useChatList,
  useThreadList,
} from '../collections'
import { resolveIsMultiSessionWorkerChat } from '../features/host-sessions/is-multi-session-worker'
import {
  buildHostHarnessCatalogChats,
  isCatalogOnlyHostHarnessChat,
  useHostSessionsCatalog,
} from '../features/host-sessions/host-harness-catalog'
import { useChatHistorySync, useCompactViewport } from '../app/useChatHistorySync'
import { ChatRightSidebar } from '../components/ChatRightSidebar'
import { ChatHeader } from '../components/ChatHeader'

export const useChatLayoutConfig = () => {
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const selectedThreadId = useChatStore((state) => state.selectedThreadId)
  const showRightSidebar = useChatStore((state) => state.showRightSidebar)
  const toggleRightSidebar = useChatStore((state) => state.toggleRightSidebar)

  // Use new collection-based hook merged with host-sessions catalog for Zero-Pod harnesses.
  const { data: chats } = useChatList()
  const hostCatalog = useHostSessionsCatalog()
  const resolvedChats = useMemo(() => {
    const podChats = chats ?? []
    const catalogChats = buildHostHarnessCatalogChats(hostCatalog.entries, podChats)
    return catalogChats.length > 0 ? [...podChats, ...catalogChats] : podChats
  }, [chats, hostCatalog.entries])

  const activeChat = useMemo(() => {
    if (!selectedChatId) return null
    return resolvedChats.find((chat) => chat.id === selectedChatId) ?? null
  }, [resolvedChats, selectedChatId])

  const isActiveCatalogOnly = isCatalogOnlyHostHarnessChat(activeChat)
  const { data: threads = [] } = useThreadList(selectedChatId || '', {
    enabled: Boolean(selectedChatId) && !isActiveCatalogOnly,
  })

  const isSecretary = Boolean(
    selectedChatId === LINX_DEFAULT_SECRETARY.chatId || isLinxDefaultSecretaryChat(activeChat),
  )
  const isMultiSessionWorker = useMemo(
    () => isActiveCatalogOnly || resolveIsMultiSessionWorkerChat(activeChat, threads, { isSecretary }),
    [activeChat, isActiveCatalogOnly, isSecretary, threads],
  )
  const isCompactViewport = useCompactViewport()
  // On compact viewports, Level 1 (ChatListPane) and Level 2 (HostSessionListView)
  // each render their own single 48px header bar, so hide the outer shell header.
  const hideHeaderOnCompact = !selectedChatId || Boolean(activeChat && isMultiSessionWorker && !selectedThreadId)

  useChatHistorySync({
    isCompact: isCompactViewport,
    selectedChatId,
    selectedThreadId,
    isMultiSessionWorker,
  })

  return useMemo(
    () => ({
      header: <ChatHeader />,
      mainTitle: activeChat?.title ?? '聊天',
      subtitle: activeChat?.description ?? '与 AI 助手协作',
      hideHeaderOnCompact,
      rightSidebar: activeChat && showRightSidebar ? <ChatRightSidebar /> : null,
      rightSidebarWidth: 320,
      rightSidebarToggle: activeChat
        ? {
            label: '聊天信息',
            open: showRightSidebar,
            onToggle: toggleRightSidebar,
          }
        : undefined,
    }),
    [activeChat, hideHeaderOnCompact, showRightSidebar, toggleRightSidebar],
  )
}
