import { Loader2, Mic, Square, Trash2, Upload } from 'lucide-react'
import type { VoiceprintRow } from '@undefineds.co/models'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

export interface VoiceprintDraft {
  label: string
  modelId: string
  isOwner: boolean
  commandAuthorized: boolean
  sampleHash: string
  sampleCount: number
}

export interface VoiceprintManagerProps {
  title?: string
  contactUri?: string | null
  contactName?: string
  allowOwnerToggle?: boolean
  rows: readonly VoiceprintRow[]
  loading: boolean
  saving: boolean
  error: string | null
  recording: boolean
  recordingSupported: boolean
  recordingUnsupportedReason?: string
  draft: VoiceprintDraft
  onDraftChange: (patch: Partial<VoiceprintDraft>) => void
  onStartRecording: () => void
  onStopRecording: () => void
  onFileSelected: (file: File) => void
  onCreate: () => void
  onRevoke: (id: string) => void
  onDelete: (id: string) => void
}

function statusBadgeLabel(status: string | null | undefined): string {
  if (status === 'claimed') return '已绑定'
  if (status === 'revoked') return '已撤销'
  return '未认领'
}

export function VoiceprintManager({
  title = '声纹记录',
  contactName,
  allowOwnerToggle = true,
  rows,
  loading,
  saving,
  error,
  recording,
  recordingSupported,
  recordingUnsupportedReason,
  draft,
  onDraftChange,
  onStartRecording,
  onStopRecording,
  onFileSelected,
  onCreate,
  onRevoke,
  onDelete,
}: VoiceprintManagerProps) {
  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-lg border border-border bg-card p-4"
      data-testid="voiceprint-manager"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          <p className="text-xs text-muted-foreground">
            {contactName
              ? `绑定联系人：${contactName}`
              : '管理你本人与重要联系人的声纹元数据（仅 Pod 本人声纹可开启指令授权）。'}
          </p>
        </div>
        <Badge variant="outline">{rows.length} 条</Badge>
      </div>

      {!recordingSupported && recordingUnsupportedReason ? (
        <div
          role="status"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          {recordingUnsupportedReason}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在读取声纹记录…
        </div>
      ) : rows.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          暂无声纹记录。你可以录制真实音频样本计算校验摘要，或上传音频样本登记元数据（不会伪造声纹向量）。
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium text-foreground">
                    {row.label || row.id}
                  </span>
                  <Badge variant={row.status === 'revoked' ? 'outline' : 'secondary'} className="text-[10px]">
                    {statusBadgeLabel(row.status)}
                  </Badge>
                  {row.isOwner ? <Badge variant="outline" className="text-[10px]">本人</Badge> : null}
                  {row.commandAuthorized ? <Badge variant="outline" className="text-[10px]">指令授权</Badge> : null}
                </div>
                <p className="truncate text-[11px] text-muted-foreground">
                  模型：{row.modelId} · 样本数：{row.sampleCount ?? 1}
                  {row.embeddingHash ? ` · 摘要：${row.embeddingHash.slice(0, 12)}…` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {row.status !== 'revoked' ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={saving}
                    onClick={() => onRevoke(row.id)}
                  >
                    撤销
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                  aria-label={`删除声纹 ${row.label || row.id}`}
                  disabled={saving}
                  onClick={() => onDelete(row.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-3 rounded-md border border-dashed border-border p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="voiceprint-label-input" className="text-xs text-muted-foreground">
              备注名称
            </label>
            <Input
              id="voiceprint-label-input"
              value={draft.label}
              onChange={(event) => onDraftChange({ label: event.target.value })}
              placeholder={contactName ? `${contactName}的声纹` : '例如：我的常用耳机声纹'}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="voiceprint-model-input" className="text-xs text-muted-foreground">
              声纹模型 ID（必填）
            </label>
            <Input
              id="voiceprint-model-input"
              value={draft.modelId}
              onChange={(event) => onDraftChange({ modelId: event.target.value })}
              placeholder="例如：cam++-speaker-v1"
            />
          </div>
        </div>

        {allowOwnerToggle ? (
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2">
              <Switch
                id="voiceprint-owner-switch"
                aria-label="本人声纹"
                checked={draft.isOwner}
                onCheckedChange={(checked) => onDraftChange({
                  isOwner: checked,
                  commandAuthorized: checked ? draft.commandAuthorized : false,
                })}
              />
              <label htmlFor="voiceprint-owner-switch">本人声纹</label>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="voiceprint-command-switch"
                aria-label="允许语音指令授权"
                checked={draft.isOwner && draft.commandAuthorized}
                disabled={!draft.isOwner}
                onCheckedChange={(checked) => onDraftChange({ commandAuthorized: checked })}
              />
              <label htmlFor="voiceprint-command-switch" className={!draft.isOwner ? 'text-muted-foreground' : undefined}>
                允许语音指令授权（仅限本人声纹）
              </label>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            联系人声纹不可开启语音指令授权（仅 Pod 本人声纹支持）。
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {recording ? (
            <Button type="button" variant="destructive" size="sm" className="h-8 gap-1.5 text-xs" onClick={onStopRecording}>
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              停止录音并计算摘要
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={!recordingSupported || saving}
              onClick={onStartRecording}
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              录制样本
            </Button>
          )}
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs hover:bg-muted/50">
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            上传音频样本
            <input
              type="file"
              accept="audio/*"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) onFileSelected(file)
                event.target.value = ''
              }}
            />
          </label>
          <Button
            type="button"
            size="sm"
            className="ml-auto h-8 text-xs"
            disabled={saving || !draft.modelId.trim()}
            onClick={onCreate}
          >
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            保存声纹记录
          </Button>
        </div>

        {draft.sampleHash ? (
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            样本 SHA-256：{draft.sampleHash}（{draft.sampleCount} 个样本）
          </p>
        ) : null}
      </div>
    </section>
  )
}
