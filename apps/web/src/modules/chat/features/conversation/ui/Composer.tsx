import { DeferredSend } from './DeferredSend'
import { useState, type KeyboardEvent } from 'react'
import { AttachmentPrimitive, ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react'
import { AudioLines, Camera, ChevronDown, FileText, Globe, ImagePlus, Mic, Paperclip, Plus, Quote, Send, Sparkles, Square, X } from 'lucide-react'
import { Command, CommandEmpty, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { useThreadList } from '../../../collections'
import { useChatStore } from '../../../store'
import { useOptionalConversationIdentity } from '../ConversationContext'
import { useWorkbenchDialogs } from '../workbench-dialogs'
import { SLASH_COMMANDS, useComposerTools, type SlashCommand } from './composer-tools'
import type { ComposerCitation } from '../useAskLinxIntoComposer'

function AttachmentChip() {
  const name = useAuiState((state) => state.attachment.name)
  const status = useAuiState((state) => state.attachment.status)
  const failed = status.type === 'incomplete'
  return (
    <AttachmentPrimitive.Root className={cn('inline-flex min-h-7 items-center gap-1.5 rounded-md bg-muted px-2 text-xs max-md:min-h-11 max-md:pr-0', failed && 'text-destructive')}>
      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="max-w-[200px] truncate">{name}</span>
      {status.type === 'running' ? <span className="text-muted-foreground">读取中</span> : null}
      {failed ? <span>打不开</span> : null}
      <AttachmentPrimitive.Remove className="inline-flex items-center justify-center rounded p-0.5 hover:bg-background max-md:min-h-11 max-md:min-w-11" aria-label={`移除 ${name}`}>
        <X className="h-3 w-3" aria-hidden="true" />
      </AttachmentPrimitive.Remove>
    </AttachmentPrimitive.Root>
  )
}

const iconButton = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted'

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

/** 消息 · 发送 · 停止 — the WeChat-style input row. Attachments never block sending. */
export function Composer({ disabled, disabledReason, citation }: { disabled?: boolean; disabledReason?: string; citation?: ComposerCitation | null }) {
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
  return (
    <ComposerPrimitive.Root className="border-t border-border/70 bg-background px-3 pb-[max(env(safe-area-inset-bottom),10px)] pt-1.5 [[data-native-platform='android']_&]:pb-[max(env(safe-area-inset-bottom),20px)] sm:px-4 sm:pb-3">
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
        <div className="mb-2 flex flex-wrap gap-1.5 empty:hidden">
          {citation ? (
            <span className="inline-flex min-h-7 items-center gap-1.5 rounded-md bg-primary/10 px-2 text-xs text-primary max-md:min-h-11 max-md:pr-0" data-testid="composer-citation">
              <Quote className="h-3.5 w-3.5" aria-hidden="true" />
              <button type="button" className="max-w-[200px] truncate hover:underline" title="打开引用的内容" onClick={citation.open}>{citation.label}</button>
              <button type="button" aria-label={`移除引用 ${citation.label}`} className="inline-flex items-center justify-center rounded p-0.5 hover:bg-background max-md:min-h-11 max-md:min-w-11" onClick={citation.remove}>
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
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
        {/* WeChat-style input area: top divider, subtle input box, tools above the text, 发送 at the bottom right. */}
        <div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="更多功能"
              aria-expanded={plusOpen}
              onClick={() => setPlusOpen((open) => !open)}
              className={cn(
                'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-muted md:hidden max-md:min-h-11 max-md:min-w-11',
                plusOpen ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
              )}
            >
              <Plus className={cn('h-5 w-5 transition-transform', plusOpen && 'rotate-45')} aria-hidden="true" />
            </button>
            <ComposerPrimitive.AddAttachment
              aria-label="添加附件"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted max-md:hidden"
            >
              <Paperclip className="h-4 w-4" aria-hidden="true" />
            </ComposerPrimitive.AddAttachment>
            <button
              type="button"
              aria-label="生成图片"
              aria-pressed={imageGeneration}
              title="生成图片（开启后持续生效，再次点击关闭）"
              onClick={() => setImageGeneration(!imageGeneration)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs hover:bg-muted',
                imageGeneration ? 'bg-primary/10 text-primary max-md:min-h-11' : 'text-muted-foreground max-md:hidden',
              )}
            >
              <ImagePlus className="h-4 w-4" aria-hidden="true" />{imageGeneration ? '生成图片' : null}
            </button>
            <button type="button" aria-label="截图记录" title="截图记录" onClick={() => openDialog('capture')} className={cn(iconButton, 'max-md:hidden')}>
              <Camera className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="联网搜索"
              aria-pressed={webSearch}
              title="联网搜索（开启后持续生效，再次点击关闭）"
              onClick={() => setWebSearch(!webSearch)}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs hover:bg-muted',
                webSearch ? 'bg-primary/10 text-primary max-md:min-h-11' : 'text-muted-foreground max-md:hidden',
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
              onClick={() => {
                if (slash.isOpen) {
                  aui.composer().setText('')
                } else {
                  aui.composer().setText('/')
                }
              }}
              className={cn(
                'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md font-mono text-sm font-semibold hover:bg-muted disabled:opacity-50 max-md:min-h-11 max-md:min-w-11',
                slash.isOpen ? 'bg-primary/10 text-primary' : 'text-muted-foreground',
              )}
            >
              /
            </button>
            {dictating ? (
              <ComposerPrimitive.StopDictation aria-label="结束语音输入" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive max-md:min-h-11 max-md:min-w-11">
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
              </ComposerPrimitive.StopDictation>
            ) : (
              <ComposerPrimitive.Dictate aria-label="语音输入" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:hidden max-md:min-h-11 max-md:min-w-11">
                <Mic className="h-4 w-4" aria-hidden="true" />
              </ComposerPrimitive.Dictate>
            )}
            <button type="button" aria-label="语音对话" title="语音对话" onClick={() => openDialog('voice')} className={cn(iconButton, 'max-md:hidden')}>
              <AudioLines className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <ComposerPrimitive.Input
            rows={1}
            onKeyDown={slash.onKeyDown}
            maxRows={6}
            aria-label="消息"
            placeholder={disabled ? disabledReason ?? '暂时不能发送' : imageGeneration ? '描述想要的图片' : '消息'}
            disabled={disabled}
            className="my-1 block min-h-10 w-full resize-none rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2 text-base outline-none placeholder:text-muted-foreground transition-colors focus-visible:border-ring/60 focus-visible:bg-background focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:min-h-16 sm:text-sm"
          />
          <div className="flex items-center justify-between gap-2">
            {identity?.modelLabel ? (
              <button
                type="button"
                aria-label={`切换模型，当前 ${identity.modelLabel}`}
                title="切换模型与偏好"
                onClick={requestExecutionConditions}
                className="inline-flex h-8 max-w-[190px] items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:min-h-11"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary/75" aria-hidden="true" />
                <span className="truncate">{identity.modelLabel}</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
              </button>
            ) : <span />}
            {running ? (
              <ComposerPrimitive.Cancel
                aria-label="停止"
                onClick={() => setStopCount(count => count + 1)}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-muted max-md:min-h-11 max-md:min-w-11 max-md:px-4 sm:h-8"
              >
                <Square className="h-3 w-3" aria-hidden="true" />停止
              </ComposerPrimitive.Cancel>
            ) : (
              <ComposerPrimitive.Send
                aria-label="发送"
                disabled={disabled}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50 max-md:min-h-11 max-md:min-w-11 max-md:px-4 sm:h-8"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />发送
              </ComposerPrimitive.Send>
            )}
          </div>
          {plusOpen ? (
            <div
              data-testid="composer-plus-panel"
              className="mt-2 grid grid-cols-3 gap-2 border-t border-border/50 pb-1 pt-2.5 md:hidden"
            >
              <ComposerPrimitive.AddAttachment
                aria-label="附件"
                onClick={() => setPlusOpen(false)}
                className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl bg-muted/50 px-2 py-2.5 text-xs text-foreground transition-colors hover:bg-muted"
              >
                <Paperclip className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                <span>附件</span>
              </ComposerPrimitive.AddAttachment>
              <button
                type="button"
                aria-label="生图"
                aria-pressed={imageGeneration}
                onClick={() => {
                  setImageGeneration(!imageGeneration)
                  setPlusOpen(false)
                }}
                className={cn(
                  'flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-xs transition-colors',
                  imageGeneration ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-foreground hover:bg-muted',
                )}
              >
                <ImagePlus className={cn('h-5 w-5', imageGeneration ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                <span>生图</span>
              </button>
              <button
                type="button"
                aria-label="联网"
                aria-pressed={webSearch}
                onClick={() => {
                  setWebSearch(!webSearch)
                  setPlusOpen(false)
                }}
                className={cn(
                  'flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-xs transition-colors',
                  webSearch ? 'bg-primary/10 text-primary' : 'bg-muted/50 text-foreground hover:bg-muted',
                )}
              >
                <Globe className={cn('h-5 w-5', webSearch ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                <span>联网</span>
              </button>
            </div>
          ) : null}
        </div>
        </div>
      </div>
    </ComposerPrimitive.Root>
  )
}
