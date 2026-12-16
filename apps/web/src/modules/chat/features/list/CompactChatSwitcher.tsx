import { Bot, Check, ChevronDown, List, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  LINX_DEFAULT_SECRETARY,
  isLinxDefaultSecretaryChat,
  useChatList,
} from '../../collections'
import { useChatStore } from '../../store'

/**
 * Compact mobile chat switcher (POA ▾):
 * Keeps the single continuous POA timeline as the default entry while letting
 * mobile users switch to human DMs or group chats without a permanent WeChat list.
 * Never exposes multiple POA topics/threads.
 */
export function CompactChatSwitcher() {
  const selectedChatId = useChatStore((state) => state.selectedChatId)
  const selectChat = useChatStore((state) => state.selectChat)
  const { data: chats = [] } = useChatList()

  const otherChats = chats.filter(
    (item) => item.id && item.id !== LINX_DEFAULT_SECRETARY.chatId && !isLinxDefaultSecretaryChat(item),
  )
  const isPoaSelected = selectedChatId === LINX_DEFAULT_SECRETARY.chatId

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-0.5 h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground md:hidden"
          aria-label="切换对话"
          title="切换对话（POA / 人际与群聊）"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60" align="start" sideOffset={8}>
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          唯一主入口
        </DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={() => selectChat(LINX_DEFAULT_SECRETARY.chatId)}
          className="cursor-pointer justify-between"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate font-medium">LinX 助手（POA）</span>
          </span>
          {isPoaSelected ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : null}
        </DropdownMenuItem>

        {otherChats.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
              人际与群聊
            </DropdownMenuLabel>
            {otherChats.slice(0, 8).map((item) => {
              const active = item.id === selectedChatId
              return (
                <DropdownMenuItem
                  key={item.id}
                  onSelect={() => selectChat(item.id)}
                  className="cursor-pointer justify-between"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Users className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{item.title || '未命名对话'}</span>
                  </span>
                  {active ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : null}
                </DropdownMenuItem>
              )
            })}
          </>
        ) : null}

        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => selectChat(null)} className="cursor-pointer">
          <List className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span>全部会话列表</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
