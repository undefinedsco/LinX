import { DeferredSend } from './DeferredSend'
import { useState, type KeyboardEvent } from 'react'
import { AttachmentPrimitive, ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react'
import { AudioLines, Camera, ChevronDown, FileText, Globe, ImagePlus, Mic, Paperclip, Plus, Quote, Send, Sparkles, Square, X } from 'lucide-react'
import { Command, CommandEmpty, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { isNativeVoiceBridgeAvailable } from '@/lib/pwa/native-voice-bridge'
import { useThreadList } from '../../../collections'
import { useChatStore } from '../../../store'
import { useOptionalConversationIdentity } from '../ConversationContext'
import { useWorkbenchDialogs } from '../workbench-dialogs'
import { SLASH_COMMANDS, useComposerTools, type SlashCommand } from './composer-tools'
import { WECHAT_COMPOSER_INPUT_CLASS, WECHAT_COMPOSER_ROOT_CLASS, WECHAT_SEND_BUTTON_CLASS } from './wechat-styles'
import type { ComposerCitation } from '../useAskLinxIntoComposer'

function AttachmentChip() {
  const name = useAuiState((state) => state.attachment.name)
  const status = useAuiState((state) => state.attachment.status)
  const failed = status.type === 'incomplete'
  return (
    <AttachmentPrimitive.Root className={cn('inline-flex min-h-7 items-center gap-1.5 rounded-md bg-muted px-2 text-xs max-md:min-h-9 max-md:pr-0', failed && 'text-destructive')}>
      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="max-w-[200px] truncate">{name}</span>
      {status.type === 'running' ? <span className="text-muted-foreground">读取中</span> : null}
      {failed ? <span>打不开</span> : null}
      <AttachmentPrimitive.Remove className="inline-flex items-center justify-center rounded p-0.5 hover:bg-background max-md:min-h-9 max-md:min-w-9" aria-label={`移除 ${name}`}>
        <X className="h-3 w-3" aria-hidden="true" />
      </AttachmentPrimitive.Remove>
    </AttachmentPrimitive.Root>
  )
}

const desktopIconButton = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted max-md:hidden'
const drawerTile = 'flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl bg-background px-2 py-2.5 text-xs text-foreground shadow-xs transition-colors hover:bg-muted'

/** `/` at the start of the message opens a small list of commands. */
function useSlashMenu(allowRelay: boolean) {
  const aui = useAui()
  const text = useAuiState((state) => state.composer.text)
  const { setWebSearch, setImageGeneration } = useComposerTools()
  const openDialog = useWorkbenchDialogs((state) => state.open)
  const identity = useOptionalConversationIdentity()
  const { data: threads = [] } = useThreadList(identity?.chatId ?? '', { enabled: Boolean(identity?.chatId) })
  const hasWorkspace = (threads as Array<{ id?: string | null; workspace?: string | null }>).some(
    (thread) => thread.id === identity?.threadId && Boolean(thread.workspace),
  )
  const [selected, setSelected] = useState<SlashCommand['id']>('generate-image')
  const isOpen = /^\/\S*$/u.test(text)
  const query = isOpen ? text.slice(1).trim().toLowerCase() : ''
  const showRelay = allowRelay && Boolean(identity?.isSecretary)
    && Boolean(identity?.podBaseUrl) && Boolean(identity?.threadId) && !identity?.isGroup
    && Boolean(identity?.hasConnectedRemoteHost)
  const commands = isOpen
    ? SLASH_COMMANDS.filter(({ id }) => {
        if (id === 'project-context') return hasWorkspace
        if (id === 'relay-dialogue' || id === 'relay-read' || id === 'relay-progress') return Boolean(showRelay)
        return true
      }).filter((command) => !query || `${command.label} ${command.keywords}`.toLowerCase().includes(query))
    : []
  const active = commands.some((command) => command.id === selected) ? selected : commands[0]?.id
  const run = (id: SlashCommand['id']) => {
    if (id === 'relay-dialogue' || id === 'relay-read' || id === 'relay-progress') {
      const drafts = { 'relay-dialogue': '/codex 对话 ', 'relay-read': '/codex 只读 ', 'relay-progress': '/codex 查看当前进度' }
      if (showRelay) aui.composer().setText(drafts[id])
      return
    }
    aui.composer().setText('')
    if (id === 'generate-image') setImageGeneration(true)
    else if (id === 'web-search') setWebSearch(true)
    else openDialog(id)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isOpen || commands.length === 0) return
    const index = commands.findIndex((command) => command.id === active)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + commands.length) % commands.length
      setSelected(commands[next].id)
    } else if (event.key === 'Enter' && !event.shiftKey && active) {
      event.preventDefault()
      run(active)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      aui.composer().setText('')
    }
  }
  return { isOpen: isOpen && commands.length > 0, commands, active, setSelected, run, onKeyDown }
}

/** WeChat-style composer: single-row bar + `+` drawer on mobile, flat desktop box with slim top toolbar. */
export function Composer({ disabled, disabledReason, placeholder, citation, onInterceptSend }: { disabled?: boolean; disabledReason?: string; placeholder?: string; citation?: ComposerCitation | null; onInterceptSend?: (text: string) => void }) {
  const running = useAuiState((state) => state.thread.isRunning)
  const dictating = useAuiState((state) => state.composer.dictation != null)
  const { webSearch, setWebSearch, imageGeneration, setImageGeneration } = useComposerTools()
  const openDialog = useWorkbenchDialogs((state) => state.open)
  const identity = useOptionalConversationIdentity()
  const requestExecutionConditions = useChatStore((state) => state.requestExecutionConditions)
  const aui = useAui()
  const draft = useAuiState((state) => state.composer.text)
  const hasAttachments = useAuiState((state) => state.composer.attachments.length > 0)
  const [stopCount, setStopCount] = useState(0)
  const [plusOpen, setPlusOpen] = useState(false)
  const plainText = !disabled && !dictating && !hasAttachments && !citation && !webSearch && !imageGeneration
  const slash = useSlashMenu(plainText)
  const canQueue = plainText && !slash.isOpen
  const hasContent = draft.trim().length > 0 || hasAttachments || Boolean(citation)
  const showMobileSend = running || hasContent
  const handleInterceptSend = () => {
    const trimmed = draft.trim()
    if (!trimmed || !onInterceptSend) return
    onInterceptSend(trimmed)
  }
  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    slash.onKeyDown(event)
    if (event.defaultPrevented) return
    if (onInterceptSend && !disabled && !running && draft.trim() && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      handleInterceptSend()
    }
  }

  return (
    <ComposerPrimitive.Root className={WECHAT_COMPOSER_ROOT_CLASS}>
      <div className="mx-auto max-w-3xl">
        {identity?.podBaseUrl && identity.threadId && (
          <DeferredSend
            key={JSON.stringify([identity.podBaseUrl, identity.chatId, identity.threadId, identity.agentId, identity.modelLabel])}
            running={running}
            stopCount={stopCount}
            disabled={!canQueue}
            draft={draft}
            clear={() => aui.composer().setText('')}
            send={text => aui.thread().append(text)}
          />
        )}
        <div className="mb-1.5 flex flex-wrap gap-1.5 empty:hidden">
          {citation ? (
            <span className="inline-flex min-h-7 items-center gap-1.5 rounded-md bg-primary/10 px-2 text-xs text-primary max-md:min-h-9 max-md:pr-0" data-testid="composer-citation">
              <Quote className="h-3.5 w-3.5" aria-hidden="true" />
              <button type="button" className="max-w-[200px] truncate hover:underline" title="打开引用的内容" onClick={citation.open}>{citation.label}</button>
              <button type="button" aria-label={`移除引用 ${citation.label}`} className="inline-flex items-center justify-center rounded p-0.5 hover:bg-background max-md:min-h-9 max-md:min-w-9" onClick={citation.remove}>
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          ) : null}
          {imageGeneration ? (
            <button type="button" aria-label="关闭生成图片" onClick={() => setImageGeneration(false)} className="inline-flex h-7 items-center gap-1 rounded-md bg-primary/10 px-2 text-xs text-primary md:hidden">
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />生成图片<X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          {webSearch ? (
            <button type="button" aria-label="关闭联网搜索" onClick={() => setWebSearch(false)} className="inline-flex h-7 items-center gap-1 rounded-md bg-primary/10 px-2 text-xs text-primary md:hidden">
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />联网搜索<X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
          <ComposerPrimitive.Attachments components={{ Attachment: AttachmentChip }} />
        </div>
        <div className="relative">
          {slash.isOpen ? (
            <Command shouldFilter={false} value={slash.active} onValueChange={(value) => slash.setSelected(value as SlashCommand['id'])} className="absolute bottom-full left-0 z-20 mb-2 h-auto w-64 rounded-lg border shadow-md">
              <CommandList aria-label="命令">
                <CommandEmpty>没有这个命令</CommandEmpty>
                {slash.commands.map((command) => (
                  <CommandItem key={command.id} value={command.id} onSelect={() => slash.run(command.id)}>{command.label}</CommandItem>
                ))}
              </CommandList>
            </Command>
          ) : null}

          <div className="flex items-end gap-1.5 md:flex-col md:items-stretch md:gap-0">
            {/* Mobile: `contents` puts Dictate on the left of the single-row bar; Desktop: slim top icon row. */}
            <div className="contents md:flex md:items-center md:gap-1 md:pb-1">
              <ComposerPrimitive.AddAttachment aria-label="添加附件" className={desktopIconButton}>
                <Paperclip className="h-4 w-4" aria-hidden="true" />
              </ComposerPrimitive.AddAttachment>
              <button
                type="button"
                aria-label="生成图片"
                aria-pressed={imageGeneration}
                title="生成图片（开启后持续生效，再次点击关闭）"
                onClick={() => setImageGeneration(!imageGeneration)}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs hover:bg-muted max-md:hidden',
                  imageGeneration ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
                )}
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />{imageGeneration ? '生成图片' : null}
              </button>
              <button type="button" aria-label="截图记录" title="截图记录" onClick={() => openDialog('capture')} className={desktopIconButton}>
                <Camera className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="联网搜索"
                aria-pressed={webSearch}
                title="联网搜索（开启后持续生效，再次点击关闭）"
                onClick={() => setWebSearch(!webSearch)}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs hover:bg-muted max-md:hidden',
                  webSearch ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
                )}
              >
                <Globe className="h-4 w-4" aria-hidden="true" />{webSearch ? '联网搜索' : null}
              </button>
              <button
                type="button"
                aria-label="快捷命令"
                aria-pressed={slash.isOpen}
                title="快捷命令（/）"
                disabled={disabled}
                onClick={() => aui.composer().setText(slash.isOpen ? '' : '/')}
                className={cn(
                  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md font-mono text-sm font-semibold hover:bg-muted disabled:opacity-50 max-md:hidden',
                  slash.isOpen ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
                )}
              >
                /
              </button>
              {isNativeVoiceBridgeAvailable() ? (
                <button
                  type="button"
                  aria-label="语音输入"
                  title="打开手机/耳机语音对话"
                  disabled={disabled}
                  onClick={() => openDialog('voice')}
                  className="order-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/80 hover:bg-muted disabled:opacity-50 md:order-none md:h-8 md:w-8 md:rounded-md md:text-muted-foreground"
                >
                  <Mic className="h-5 w-5 md:h-4 md:w-4" aria-hidden="true" />
                </button>
              ) : dictating ? (
                <ComposerPrimitive.StopDictation
                  aria-label="结束语音输入"
                  className="order-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive md:order-none md:h-8 md:w-8 md:rounded-md"
                >
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                </ComposerPrimitive.StopDictation>
              ) : (
                <ComposerPrimitive.Dictate
                  aria-label="语音输入"
                  className="order-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/80 hover:bg-muted disabled:hidden md:order-none md:h-8 md:w-8 md:rounded-md md:text-muted-foreground"
                >
                  <Mic className="h-5 w-5 md:h-4 md:w-4" aria-hidden="true" />
                </ComposerPrimitive.Dictate>
              )}
              <button type="button" aria-label="语音对话" title="语音对话" onClick={() => openDialog('voice')} className={desktopIconButton}>
                <AudioLines className="h-4 w-4" aria-hidden="true" />
              </button>
              {identity?.modelLabel ? (
                identity.isHostHarness ? (
                  <span
                    data-testid="composer-model-label"
                    title={`当前会话模型：${identity.modelLabel}`}
                    className="ml-auto inline-flex h-8 max-w-[190px] items-center gap-1 rounded-md px-2 text-xs text-muted-foreground max-md:hidden"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary/75" aria-hidden="true" />
                    <span className="truncate">{identity.modelLabel}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`切换模型，当前 ${identity.modelLabel}`}
                    title="切换模型与偏好"
                    onClick={requestExecutionConditions}
                    className="ml-auto inline-flex h-8 max-w-[190px] items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:hidden"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary/75" aria-hidden="true" />
                    <span className="truncate">{identity.modelLabel}</span>
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                  </button>
                )
              ) : null}
            </div>

            <ComposerPrimitive.Input
              rows={1}
              onKeyDown={handleInputKeyDown}
              maxRows={5}
              aria-label="消息"
              placeholder={disabled ? disabledReason ?? '暂时不能发送' : imageGeneration ? '描述想要的图片' : placeholder ?? '随时提问，@ 可提及，/ 可执行操作'}
              disabled={disabled}
              className={WECHAT_COMPOSER_INPUT_CLASS}
            />

            <div className="order-3 flex shrink-0 items-center md:order-none md:justify-end md:pt-1">
              {!showMobileSend ? (
                <button
                  type="button"
                  aria-label="更多功能"
                  aria-expanded={plusOpen}
                  onClick={() => setPlusOpen((open) => !open)}
                  className={cn(
                    'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors hover:bg-muted md:hidden',
                    plusOpen ? 'border-primary/40 bg-primary/10 text-primary' : 'border-foreground/40 text-foreground/80',
                  )}
                >
                  <Plus className={cn('h-5 w-5 transition-transform', plusOpen && 'rotate-45')} aria-hidden="true" />
                </button>
              ) : null}
              {running ? (
                <ComposerPrimitive.Cancel
                  aria-label="停止"
                  onClick={() => setStopCount(count => count + 1)}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-muted md:h-8"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />停止
                </ComposerPrimitive.Cancel>
              ) : onInterceptSend ? (
                <button
                  type="button"
                  aria-label="发送"
                  disabled={disabled || !hasContent}
                  onClick={handleInterceptSend}
                  className={cn(WECHAT_SEND_BUTTON_CLASS, !showMobileSend && 'max-md:hidden')}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />发送
                </button>
              ) : (
                <ComposerPrimitive.Send
                  aria-label="发送"
                  disabled={disabled}
                  className={cn(WECHAT_SEND_BUTTON_CLASS, !showMobileSend && 'max-md:hidden')}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />发送
                </ComposerPrimitive.Send>
              )}
            </div>
          </div>

          {plusOpen ? (
            <div data-testid="composer-plus-panel" className="mt-2 grid grid-cols-3 gap-2 border-t border-border/60 pb-1 pt-2.5 md:hidden">
              <ComposerPrimitive.AddAttachment aria-label="附件" onClick={() => setPlusOpen(false)} className={drawerTile}>
                <Paperclip className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                <span>附件</span>
              </ComposerPrimitive.AddAttachment>
              <button
                type="button"
                aria-label="生成图片"
                aria-pressed={imageGeneration}
                onClick={() => { setImageGeneration(!imageGeneration); setPlusOpen(false) }}
                className={cn(drawerTile, imageGeneration && 'bg-primary/10 text-primary')}
              >
                <ImagePlus className={cn('h-5 w-5', imageGeneration ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                <span>生成图片</span>
              </button>
              <button
                type="button"
                aria-label="联网搜索"
                aria-pressed={webSearch}
                onClick={() => { setWebSearch(!webSearch); setPlusOpen(false) }}
                className={cn(drawerTile, webSearch && 'bg-primary/10 text-primary')}
              >
                <Globe className={cn('h-5 w-5', webSearch ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                <span>联网搜索</span>
              </button>
              <button
                type="button"
                aria-label="快捷命令"
                disabled={disabled}
                onClick={() => { aui.composer().setText(slash.isOpen ? '' : '/'); setPlusOpen(false) }}
                className={cn(drawerTile, 'disabled:opacity-50')}
              >
                <span className="flex h-5 w-5 items-center justify-center font-mono text-base font-semibold text-muted-foreground">/</span>
                <span>快捷命令</span>
              </button>
              <button
                type="button"
                aria-label="语音对话"
                onClick={() => { openDialog('voice'); setPlusOpen(false) }}
                className={drawerTile}
              >
                <AudioLines className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                <span>语音对话</span>
              </button>
              {identity?.modelLabel && !identity.isHostHarness ? (
                <button
                  type="button"
                  aria-label={`切换模型，当前 ${identity.modelLabel}`}
                  onClick={() => { requestExecutionConditions(); setPlusOpen(false) }}
                  className={drawerTile}
                >
                  <Sparkles className="h-5 w-5 text-primary/75" aria-hidden="true" />
                  <span className="max-w-full truncate">切换模型</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </ComposerPrimitive.Root>
  )
}
