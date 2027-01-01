import { useState, type MouseEvent } from 'react'
import { ActionBarPrimitive, AttachmentPrimitive, BranchPickerPrimitive, MessagePrimitive, useAuiState } from '@assistant-ui/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import {
  AlertCircle,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  FilePenLine,
  FileText,
  Loader2,
  RotateCcw,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  HOST_ACTIVITY_GROUP_TOOL_NAME,
  parseHostSessionMessageActivities,
  type HostSessionActivityKind,
  type HostSessionActivityStatus,
} from '../../../data/host-session-api'
import { isLinxCardPart, LinxCardPart } from '../cards/CardCatalog'
import { useOptionalConversationIdentity } from '../ConversationContext'
import { summarizeHostSessionActivities } from '../host-harness-conversation'
import { MarkdownText, PlainText } from './MarkdownText'
import { EditComposer } from './message-actions/EditComposer'
import { MessageActionsBoundary } from './MessageActions'
import { MessageToolbar } from './MessageToolbar'
import { ProcessLine } from './ProcessLine'
import { SourcesLine } from './SourcesLine'
import { useSpeakerName } from './speaker'
import { ASSISTANT_CONTENT_WRAPPER_CLASS } from './wechat-styles'

function Avatar({ name, assistant, compact = false, className }: { name: string; assistant: boolean; compact?: boolean; className?: string }) {
  // Assistants always show “AI” (W5: only the avatar tells people and assistants apart).
  const initial = Array.from(name.trim())[0] ?? '我'
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-md font-semibold',
        compact ? 'h-5 w-5 text-[10px]' : 'h-9 w-9 text-[13px]',
        assistant ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
        className,
      )}
    >
      {assistant ? 'AI' : initial}
    </span>
  )
}

const FRIENDLY_TOOL_LABELS: Record<string, { running: string; done: string }> = {
  pod_list_files: { running: '正在查看文件列表…', done: '已查看文件列表' },
  pod_search_files: { running: '正在搜索文件…', done: '已搜索文件' },
  pod_read_file: { running: '正在读取文件…', done: '已读取文件' },
  files_create: { running: '正在创建文件…', done: '已创建文件' },
  files_edit: { running: '正在修改文件…', done: '已修改文件' },
  list_devices: { running: '正在查看已连接设备…', done: '已查看已连接设备' },
  dispatch_task: { running: '正在派发任务…', done: '已派发任务' },
  list_tasks: { running: '正在查看任务列表…', done: '已查看任务列表' },
  get_task_result: { running: '正在读取任务结果…', done: '已读取任务结果' },
  approve_run: { running: '正在处理审批…', done: '已处理审批' },
  stop_run: { running: '正在停止任务…', done: '已停止任务' },
  web_search: { running: '正在联网搜索…', done: '已完成联网搜索' },
  image_generation: { running: '正在生成图片…', done: '已生成图片' },
}

export function formatToolLineText(toolName: string, running: boolean): string {
  const known = FRIENDLY_TOOL_LABELS[toolName]
  if (known) return running ? known.running : known.done
  return running ? '正在执行操作…' : '已完成操作'
}

const ACTIVITY_KIND_ICON: Record<HostSessionActivityKind, typeof Wrench> = {
  command: Terminal,
  read: FileText,
  edit: FilePenLine,
  search: Search,
  subagent: Bot,
  tool: Wrench,
}

function ActivityStatusIndicator({ status }: { status?: HostSessionActivityStatus }) {
  if (status === 'running') {
    return <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" aria-label="进行中" />
  }
  if (status === 'failed') {
    return <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" aria-label="失败" />
  }
  if (status === 'completed') {
    return <Check className="h-3 w-3 shrink-0 text-muted-foreground/80" aria-label="已完成" />
  }
  return null
}

function DefaultToolLine({ toolName, running }: { toolName: string; running: boolean }) {
  return (
    <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
      {running ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Wrench className="h-3 w-3" aria-hidden="true" />}
      {formatToolLineText(toolName, running)}
    </p>
  )
}

function HostActivityGroup(props: ToolCallMessagePartProps) {
  const args = props.args && typeof props.args === 'object' && !Array.isArray(props.args)
    ? props.args as Record<string, unknown>
    : null
  const activities = parseHostSessionMessageActivities(args?.activities) ?? []
  const running = props.result === undefined
  if (activities.length === 0) {
    return <DefaultToolLine toolName={props.toolName} running={running} />
  }
  const rawSummary = typeof args?.summary === 'string' ? args.summary.trim() : ''
  const summary = rawSummary || summarizeHostSessionActivities(activities) || formatToolLineText(props.toolName, running)

  return (
    <details
      className="group w-full min-w-0 max-w-full text-xs text-muted-foreground sm:max-w-[560px]"
      data-testid="host-activity-group"
    >
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden max-md:min-h-11">
        <ChevronRight
          className="h-3 w-3 shrink-0 transition-transform group-open:rotate-90"
          aria-hidden="true"
        />
        {running ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" /> : null}
        <span className="min-w-0 break-words">{summary}</span>
      </summary>
      <ul className="mt-1 flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2">
        {activities.map((activity) => {
          const KindIcon = ACTIVITY_KIND_ICON[activity.kind] ?? Wrench
          return (
            <li key={activity.id} className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
              <KindIcon className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 break-words text-foreground/85">{activity.label}</span>
                  <ActivityStatusIndicator status={activity.status} />
                </div>
                {activity.detail ? (
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-[11px] text-muted-foreground/90">
                    {activity.detail}
                  </p>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

/** Tool work stays one quiet line; the process line already summarises it. */
function ToolLine(props: ToolCallMessagePartProps) {
  if (isLinxCardPart(props)) return <LinxCardPart {...props} />
  if (props.toolName === HOST_ACTIVITY_GROUP_TOOL_NAME) return <HostActivityGroup {...props} />
  return <DefaultToolLine toolName={props.toolName} running={props.result === undefined} />
}

function Reasoning({ text }: { text: string }) {
  if (!text) return null
  return (
    <details className="max-w-[440px] px-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none">思考过程</summary>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </details>
  )
}

function FileChip() {
  const name = useAuiState((state) => state.attachment.name)
  return (
    <AttachmentPrimitive.Root className="inline-flex h-7 items-center gap-1.5 rounded-md bg-muted px-2 text-xs">
      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="max-w-[220px] truncate">{name}</span>
    </AttachmentPrimitive.Root>
  )
}

function BranchPicker() {
  return (
    <BranchPickerPrimitive.Root hideWhenSingleBranch className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
      <BranchPickerPrimitive.Previous className="inline-flex shrink-0 items-center justify-center rounded p-0.5 hover:bg-muted max-md:min-h-11 max-md:min-w-11" aria-label="上一个版本"><ChevronLeft className="h-3.5 w-3.5" /></BranchPickerPrimitive.Previous>
      <span className="whitespace-nowrap"><BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count /></span>
      <BranchPickerPrimitive.Next className="inline-flex shrink-0 items-center justify-center rounded p-0.5 hover:bg-muted max-md:min-h-11 max-md:min-w-11" aria-label="下一个版本"><ChevronRight className="h-3.5 w-3.5" /></BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  )
}

function shouldToggleToolbarFromTap(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('a, button, summary, input, textarea, select, [role="button"], [role="menuitem"], [data-toolbar-touch-visible]')) {
    return false
  }
  const selection = typeof window !== 'undefined' ? window.getSelection?.()?.toString() : ''
  return !selection
}

function Speaker({ role, avatar }: { role: 'user' | 'assistant'; avatar?: { name: string; assistant: boolean } }) {
  const name = useSpeakerName(role)
  if (!name) return null
  if (!avatar) {
    return <span className="px-1 text-xs text-muted-foreground" data-testid="speaker-name">{name}</span>
  }
  return (
    <div className="flex items-center gap-1.5">
      <Avatar name={avatar.name} assistant={avatar.assistant} compact className="sm:hidden" />
      <span className="px-1 text-xs text-muted-foreground" data-testid="speaker-name">{name}</span>
    </div>
  )
}

export function UserMessage() {
  const messageId = useAuiState((state) => state.message.id)
  const identity = useOptionalConversationIdentity()
  const speaker = useSpeakerName('user')
  const editing = useAuiState((state) => state.composer.isEditing)
  const [toolbarOpen, setToolbarOpen] = useState(false)
  return (
    <MessagePrimitive.Root className="group/message flex items-start justify-end gap-2.5" data-role="user" data-message-id={messageId}>
      <MessageActionsBoundary role="user" disabled={editing}>
      <div
        className="flex min-w-0 max-w-[88%] flex-col items-end gap-1.5 sm:max-w-[68%]"
        onClick={(event) => {
          if (shouldToggleToolbarFromTap(event)) setToolbarOpen((open) => !open)
        }}
      >
        <Speaker role="user" />
        {editing ? (
          <EditComposer />
        ) : (
          <>
            <MessagePrimitive.Parts components={{ Text: PlainText }} />
            <div className="flex flex-wrap justify-end gap-1.5">
              <MessagePrimitive.Attachments components={{ Attachment: FileChip }} />
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <BranchPicker />
              <MessageToolbar role="user" revealed={toolbarOpen} />
            </div>
          </>
        )}
      </div>
      </MessageActionsBoundary>
      <Avatar name={speaker ?? identity?.selfName ?? '我'} assistant={false} className="hidden sm:inline-flex" />
    </MessagePrimitive.Root>
  )
}

export function SystemMessage() {
  const messageId = useAuiState((state) => state.message.id)
  const text = useAuiState((state) => state.message.content.map((part) => (part.type === 'text' ? part.text : '')).join('').trim())
  if (!text) return null
  return (
    <MessagePrimitive.Root className="flex justify-center py-0.5" data-role="system" data-message-id={messageId}>
      <p className="max-w-[80%] rounded-full bg-muted/60 px-3 py-1 text-center text-xs text-muted-foreground">{text}</p>
    </MessagePrimitive.Root>
  )
}

export function AssistantMessage() {
  const messageId = useAuiState((state) => state.message.id)
  const identity = useOptionalConversationIdentity()
  const status = useAuiState((state) => state.message.status)
  const running = status?.type === 'running'
  const empty = useAuiState((state) => state.message.content.length === 0)
  const hasText = useAuiState((state) => state.message.content.some((part) => part.type === 'text' && part.text.trim().length > 0))
  const error = status?.type === 'incomplete' && status.reason === 'error' ? status.error : undefined
  const cancelled = status?.type === 'incomplete' && status.reason === 'cancelled'
  const text = useAuiState((state) => state.message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''))
  const [toolbarOpen, setToolbarOpen] = useState(false)
  // A failed run says so once: when the bubble already carries the reason
  // (a legacy saved failure message), only the retry action is added below it.
  const errorText = typeof error === 'string' && error.trim() ? error.trim() : error ? '这次没有完成，可以重试。' : ''
  const failureInBubble = Boolean(errorText) && text.includes(errorText)

  // Error-only turn: render a quiet error notice strip without AI Avatar, MarkdownText, or MessageToolbar.
  if (error && !hasText) {
    return (
      <MessagePrimitive.Root
        className="group/message flex items-center gap-2 sm:pl-11"
        data-role="assistant"
        data-notice="error"
        data-message-id={messageId}
      >
        <div
          role="alert"
          className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive sm:max-w-[72%]"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{errorText}</span>
          <ActionBarPrimitive.Reload className="inline-flex shrink-0 items-center gap-1 rounded-md border border-destructive/25 bg-background px-2 py-0.5 text-xs font-medium text-foreground shadow-xs hover:bg-muted max-md:min-h-11 max-md:px-3">
            <RotateCcw className="h-3 w-3" aria-hidden="true" />重试
          </ActionBarPrimitive.Reload>
        </div>
        <BranchPicker />
      </MessagePrimitive.Root>
    )
  }

  // Cancelled with zero generated output: render a quiet muted status line without AI bubble or toolbar.
  if (cancelled && !hasText) {
    return (
      <MessagePrimitive.Root
        className="group/message flex items-center gap-2 sm:pl-11"
        data-role="assistant"
        data-notice="cancelled"
        data-message-id={messageId}
      >
        <p role="status" className="text-xs text-muted-foreground">已停止生成</p>
        <BranchPicker />
      </MessagePrimitive.Root>
    )
  }

  return (
    <MessagePrimitive.Root className="group/message flex items-start gap-2.5" data-role="assistant" data-message-id={messageId}>
      <Avatar name={identity?.agentName ?? 'AI'} assistant className="hidden sm:inline-flex" />
      <MessageActionsBoundary role="assistant">
      <div
        className={ASSISTANT_CONTENT_WRAPPER_CLASS}
        onClick={(event) => {
          if (shouldToggleToolbarFromTap(event)) setToolbarOpen((open) => !open)
        }}
      >
        <Speaker
          role="assistant"
          avatar={identity?.isGroup ? { name: identity.agentName, assistant: true } : undefined}
        />
        <MessagePrimitive.Parts
          components={{
            Text: MarkdownText,
            Reasoning: ({ text }) => <Reasoning text={text} />,
            tools: { Override: ToolLine },
            data: {
              by_name: {
                'agui-activity/linx-progress': ({ name, data }) => <ProcessLine name={name} data={data} />,
                'agui-activity/linx-sources': ({ name, data }) => <SourcesLine name={name} data={data} />,
              },
              Fallback: () => null,
            },
          }}
        />
        {identity?.isGroup && !running && hasText ? (
          <p className="px-1 text-xs text-muted-foreground">只用了这个群里的消息</p>
        ) : null}
        {running && empty ? (
          <p role="status" className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />正在处理…
          </p>
        ) : null}
        {error ? (
          <div
            role={failureInBubble ? undefined : 'alert'}
            className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-md border border-destructive/20 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {failureInBubble ? null : <span className="min-w-0 break-words">{errorText}</span>}
            <ActionBarPrimitive.Reload className="inline-flex shrink-0 items-center gap-1 rounded border border-destructive/25 bg-background px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted max-md:min-h-11 max-md:px-3">
              <RotateCcw className="h-3 w-3" aria-hidden="true" />重试
            </ActionBarPrimitive.Reload>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <MessageToolbar role="assistant" revealed={toolbarOpen} />
          <BranchPicker />
        </div>
      </div>
      </MessageActionsBoundary>
    </MessagePrimitive.Root>
  )
}
