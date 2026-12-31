/**
 * Declarative New Host Session picker (Harness + Device + Repository/Workspace).
 *
 * Zero hardcoded harness branches: every option is rendered from server-declared
 * `harnesses` capabilities (or catalog-derived read-only fallbacks) using
 * `resolveHostHarnessIconUrl`. Creates a lightweight client-only draft session
 * (zero Pod RDF writes); the native session is materialized on the first send.
 */
import { useEffect, useMemo, useState } from 'react'
import { FolderGit2, Monitor, Search, Terminal, ChevronDown, ChevronRight } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { deriveHostHarnessCapabilities } from '../data/host-session-api'
import { resolveHostHarnessIconUrl } from '../features/conversation/host-harness-conversation'
import { useHostSessionsCatalog } from '../features/host-sessions/host-harness-catalog'
import {
  buildHostSessionDevices,
  buildHostSessionRepositories,
  isValidAbsoluteWorkspacePath,
  useDraftHostSessionStore,
  type DraftHostSession,
} from '../features/host-sessions/draft-host-session'

export interface NewHostSessionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultHarnessId?: string | null
  /** Optional Pod workspace absolute paths to surface alongside recent catalog cwds. */
  podWorkspaces?: readonly string[]
  onCreated: (draft: DraftHostSession) => void
}

export function NewHostSessionDialog({
  open,
  onOpenChange,
  defaultHarnessId,
  podWorkspaces,
  onCreated,
}: NewHostSessionDialogProps) {
  const hostCatalog = useHostSessionsCatalog()
  const createDraft = useDraftHostSessionStore((state) => state.createDraft)

  const harnesses = useMemo(
    () => deriveHostHarnessCapabilities(hostCatalog.entries, hostCatalog.harnesses),
    [hostCatalog.entries, hostCatalog.harnesses],
  )
  const devices = useMemo(
    () => buildHostSessionDevices(hostCatalog.entries),
    [hostCatalog.entries],
  )
  const hasServerDeclaredHarnesses = Boolean(hostCatalog.harnesses && hostCatalog.harnesses.length > 0)

  const [selectedHarnessId, setSelectedHarnessId] = useState('')
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [selectedCwd, setSelectedCwd] = useState('')
  const [repoQuery, setRepoQuery] = useState('')
  const [manualOpen, setManualOpen] = useState(false)
  const [manualPath, setManualPath] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setErrorMessage(null)
    setRepoQuery('')

    const normalizedDefault = defaultHarnessId?.trim().toLowerCase() ?? ''
    const matchingDefault = harnesses.find((item) => item.harnessId === normalizedDefault)
    const firstCreatable = harnesses.find((item) => item.supportsCreate)
    const initialHarness = matchingDefault?.supportsCreate
      ? matchingDefault
      : firstCreatable ?? matchingDefault ?? harnesses[0]
    setSelectedHarnessId(initialHarness?.harnessId ?? normalizedDefault)

    const onlineDevices = devices.filter((device) => device.online)
    const initialDevice = onlineDevices.length === 1
      ? onlineDevices[0]
      : onlineDevices[0] ?? devices[0]
    setSelectedDeviceId(initialDevice?.deviceId ?? '')
  }, [defaultHarnessId, devices, harnesses, open])

  const repositories = useMemo(
    () => buildHostSessionRepositories(hostCatalog.entries, selectedDeviceId, podWorkspaces),
    [hostCatalog.entries, podWorkspaces, selectedDeviceId],
  )

  const filteredRepositories = useMemo(() => {
    const q = repoQuery.trim().toLowerCase()
    if (!q) return repositories
    return repositories.filter((repo) => (
      repo.name.toLowerCase().includes(q) || repo.path.toLowerCase().includes(q)
    ))
  }, [repoQuery, repositories])

  useEffect(() => {
    if (!open) return
    if (repositories.length === 0) {
      setSelectedCwd('')
      setManualOpen(true)
      return
    }
    setSelectedCwd((current) => (
      current && repositories.some((repo) => repo.path === current)
        ? current
        : repositories[0].path
    ))
    setManualOpen(false)
  }, [open, repositories, selectedDeviceId])

  const selectedHarness = harnesses.find((item) => item.harnessId === selectedHarnessId) ?? null
  const selectedDevice = devices.find((item) => item.deviceId === selectedDeviceId) ?? null
  const effectiveCwd = (manualPath.trim() || selectedCwd.trim())
  const canSubmit = Boolean(
    selectedHarness
    && selectedHarness.supportsCreate
    && selectedDevice
    && isValidAbsoluteWorkspacePath(effectiveCwd),
  )

  const handleSubmit = () => {
    if (!selectedHarness) {
      setErrorMessage('请先选择一个宿主机工具。')
      return
    }
    if (!selectedHarness.supportsCreate) {
      setErrorMessage('该工具暂不支持从远端新建会话。')
      return
    }
    if (!selectedDevice) {
      setErrorMessage('请先选择一台宿主机设备。')
      return
    }
    if (!isValidAbsoluteWorkspacePath(effectiveCwd)) {
      setErrorMessage('请输入有效的绝对目录路径（如 /Users/you/repo 或 C:\\repo）。')
      return
    }

    const draft = createDraft({
      harnessId: selectedHarness.harnessId,
      harnessName: selectedHarness.harnessName,
      deviceId: selectedDevice.deviceId,
      hostName: selectedDevice.hostName,
      cwd: effectiveCwd,
      webrtcSupported: selectedDevice.webrtcSupported,
      ...(selectedDevice.directBaseUrl ? { directBaseUrl: selectedDevice.directBaseUrl } : {}),
    })
    onOpenChange(false)
    onCreated(draft)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-sm:w-[calc(100vw-1.5rem)] max-sm:max-h-[90dvh] max-sm:overflow-y-auto">
        <DialogHeader>
          <DialogTitle>新建宿主机对话</DialogTitle>
          <DialogDescription>
            选择工具、设备和工作目录后立即进入草稿对话，发送首条消息时在宿主机创建会话。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-1">
          {/* Harness picker */}
          <section className="space-y-2" aria-label="选择工具">
            <h4 className="text-xs font-medium text-muted-foreground">工具</h4>
            {!hasServerDeclaredHarnesses && harnesses.length > 0 ? (
              <p
                role="status"
                data-testid="harness-capabilities-missing-notice"
                className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
              >
                当前服务端尚未上报工具创建能力，请确认宿主机与服务端已升级。
              </p>
            ) : null}
            {harnesses.length === 0 ? (
              <p className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                暂无可用的宿主机工具，请先确认宿主机设备已连接。
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="宿主机工具">
                {harnesses.map((harness) => {
                  const iconUrl = resolveHostHarnessIconUrl({
                    metadata: { harnessId: harness.harnessId, harnessName: harness.harnessName },
                    title: harness.harnessName,
                  })
                  const selected = harness.harnessId === selectedHarnessId
                  const disabled = !harness.supportsCreate
                  return (
                    <button
                      key={harness.harnessId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={disabled}
                      data-testid={`harness-option-${harness.harnessId}`}
                      onClick={() => {
                        setSelectedHarnessId(harness.harnessId)
                        setErrorMessage(null)
                      }}
                      className={cn(
                        'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors max-md:min-h-11',
                        selected && !disabled
                          ? 'border-primary bg-primary/5 text-foreground'
                          : 'border-border/70 bg-background text-foreground hover:bg-muted/50',
                        disabled && 'cursor-not-allowed opacity-60 hover:bg-background',
                      )}
                    >
                      {iconUrl ? (
                        <img src={iconUrl} alt="" className="h-5 w-5 shrink-0 rounded-sm object-contain" />
                      ) : (
                        <Terminal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{harness.harnessName}</span>
                        {disabled ? (
                          <span className="block text-[11px] leading-tight text-muted-foreground">
                            该工具暂不支持从远端新建会话
                          </span>
                        ) : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          {/* Device picker */}
          <section className="space-y-2" aria-label="选择设备">
            <h4 className="text-xs font-medium text-muted-foreground">设备</h4>
            {devices.length === 0 ? (
              <p className="rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                暂无已发现的宿主机设备。
              </p>
            ) : (
              <div className="space-y-1.5" role="radiogroup" aria-label="宿主机设备">
                {devices.map((device) => {
                  const selected = device.deviceId === selectedDeviceId
                  return (
                    <button
                      key={device.deviceId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-testid={`device-option-${device.deviceId}`}
                      onClick={() => {
                        setSelectedDeviceId(device.deviceId)
                        setErrorMessage(null)
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors max-md:min-h-11',
                        selected
                          ? 'border-primary bg-primary/5 text-foreground'
                          : 'border-border/70 bg-background text-foreground hover:bg-muted/50',
                      )}
                    >
                      <Monitor className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{device.hostName}</span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className={cn('h-2 w-2 rounded-full', device.online ? 'bg-emerald-500' : 'bg-muted-foreground/40')}
                          aria-hidden="true"
                        />
                        {device.online ? '在线' : '离线'}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
            {selectedDevice && !selectedDevice.online ? (
              <p
                role="status"
                data-testid="selected-device-offline-warning"
                className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
              >
                该设备当前离线，可先进入草稿，但需要设备上线后才能发送首条消息创建会话。
              </p>
            ) : null}
          </section>

          {/* Repository / Workspace picker */}
          <section className="space-y-2" aria-label="选择仓库">
            <h4 className="text-xs font-medium text-muted-foreground">工作目录 / 仓库</h4>
            {repositories.length > 0 ? (
              <>
                <div className="relative">
                  <Search
                    strokeWidth={1.5}
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={repoQuery}
                    onChange={(event) => setRepoQuery(event.target.value)}
                    placeholder="搜索仓库或路径…"
                    aria-label="搜索仓库或路径"
                    className="h-9 pl-8 text-sm max-md:h-11"
                  />
                </div>
                <div
                  className="max-h-44 space-y-1 overflow-y-auto pr-1"
                  role="radiogroup"
                  aria-label="最近使用的仓库"
                >
                  {filteredRepositories.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">没有匹配的仓库</p>
                  ) : (
                    filteredRepositories.map((repo) => {
                      const selected = !manualPath.trim() && repo.path === selectedCwd
                      return (
                        <button
                          key={repo.path}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid="repo-option"
                          onClick={() => {
                            setSelectedCwd(repo.path)
                            setManualPath('')
                            setErrorMessage(null)
                          }}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors max-md:min-h-11',
                            selected
                              ? 'border-primary bg-primary/5 text-foreground'
                              : 'border-border/60 bg-background text-foreground hover:bg-muted/50',
                          )}
                        >
                          <FolderGit2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{repo.name}</span>
                            <span className="block truncate font-mono text-[11px] text-muted-foreground">{repo.path}</span>
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </>
            ) : null}

            <button
              type="button"
              onClick={() => setManualOpen((prev) => !prev)}
              aria-expanded={manualOpen}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10"
            >
              {manualOpen
                ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
              手动输入目录路径
            </button>
            {manualOpen ? (
              <Input
                value={manualPath}
                onChange={(event) => {
                  setManualPath(event.target.value)
                  setErrorMessage(null)
                }}
                placeholder="/Users/you/projects/my-repo"
                aria-label="手动输入目录路径"
                className="h-9 font-mono text-xs max-md:h-11"
              />
            ) : null}
          </section>

          {errorMessage ? (
            <p role="alert" className="text-xs text-destructive">{errorMessage}</p>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" className="max-md:min-h-11" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button className="max-md:min-h-11" disabled={!canSubmit} onClick={handleSubmit}>
            开始对话
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
