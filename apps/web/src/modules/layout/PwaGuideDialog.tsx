import { Bell, CheckCircle2, Download, Mail, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'

export interface PwaGuideDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function PwaGuideDialog({ open, onOpenChange }: PwaGuideDialogProps) {
  const { env, canInstall, promptInstall, requestNotifications } = usePwaEnvironment()

  const platformSummary = env.platform === 'ios'
    ? 'iOS Safari'
    : env.platform === 'harmonyos'
      ? '纯血鸿蒙（ArkWeb / 浏览器）'
      : env.platform === 'android'
        ? 'Android 浏览器'
        : '桌面浏览器'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-md bg-card text-foreground">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-base">
            {env.isNativeApp ? (
              <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
            ) : (
              <Smartphone className="h-4 w-4 text-primary" aria-hidden="true" />
            )}
            {env.isNativeApp ? '通知提醒' : '添加到主屏幕与锁屏通知'}
          </DialogTitle>
          {!env.isNativeApp ? (
            <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
              无需安装原生客户端，将 LinX 添加到主屏幕即可获得接近原生的全屏体验与审批提醒。
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="space-y-3 text-sm">
          {!env.isNativeApp ? (
            <div className="rounded-xl border border-border/60 bg-background/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">主屏幕安装状态</span>
                <span className="text-xs text-muted-foreground">{platformSummary}</span>
              </div>

              {env.isStandalone ? (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-success">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  已从主屏幕独立模式运行
                </p>
              ) : canInstall ? (
                <div className="mt-2.5 space-y-2">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    当前浏览器支持一键固定到桌面，冷启动直接进入暖纸界面。
                  </p>
                  <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={() => void promptInstall()}>
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    添加到主屏幕
                  </Button>
                </div>
              ) : env.platform === 'ios' ? (
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
                  <li>点击 Safari 底部的「分享」按钮（方框带向上箭头）。</li>
                  <li>向上滑找到并点击「添加到主屏幕」，然后从桌面图标打开 LinX。</li>
                </ol>
              ) : env.platform === 'harmonyos' ? (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  在华为浏览器右下角菜单选择「添加到桌面」即可作为独立入口使用；登录全程使用同页重定向 OIDC，不丢失会话。
                </p>
              ) : (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  在浏览器地址栏或菜单中选择「安装应用 / 添加到主屏幕」，即可独立窗口运行。
                </p>
              )}
            </div>
          ) : null}

          <div className="rounded-xl border border-border/60 bg-background/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium text-foreground">
                <Bell className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                高风险审批与交付提醒
              </span>
              <span className="text-xs text-muted-foreground">
                {env.notificationPermission === 'granted'
                  ? '已授权'
                  : env.notificationPermission === 'denied'
                    ? '已关闭'
                    : env.supportsWebPush
                      ? '未开启'
                      : '系统受限'}
              </span>
            </div>

            {env.supportsWebPush ? (
              <div className="mt-2.5 space-y-2">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  开启后，后台任务需要拍板或交付验收时，点击系统通知可直接跳回对应收件箱卡片。
                </p>
                {env.notificationPermission === 'granted' ? (
                  <p className="flex items-center gap-1.5 text-xs text-success">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    已开启浏览器系统通知
                  </p>
                ) : env.notificationPermission === 'denied' ? (
                  <p className="text-xs text-muted-foreground">
                    系统通知权限被拦截，请在手机或浏览器设置中重新允许 LinX 发送通知。
                  </p>
                ) : (
                  <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => void requestNotifications()}>
                    开启系统通知
                  </Button>
                )}
              </div>
            ) : (
              <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
                <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span>
                  {env.isNativeApp
                    ? '当前应用内暂不支持系统推送，LinX 会优先通过收件箱角标与系统邮件提醒兜底触达。'
                    : env.platform === 'ios' && !env.isStandalone
                      ? 'iOS 需先完成上方「添加到主屏幕」再打开，才可开启锁屏 Web Push 通知。'
                      : '当前环境暂不支持 Web Push，LinX 会优先通过收件箱角标与系统邮件提醒兜底触达。'}
                </span>
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
