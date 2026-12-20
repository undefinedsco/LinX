import { useCallback, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'
import { getRuntimeShellInfo } from '@/lib/runtime-shell'
import { useAppUpdateStatus } from '@/modules/layout/use-app-update-status'
import { useRunningTaskCount } from '@/modules/layout/use-running-task-count'
import { useThemePreference, type ThemePreference } from '@/modules/layout/use-theme-mode'
import { requestOpenPwaGuide, requestOpenServiceManagement } from '../../data/platform-actions'
import { getSettingsSectionsForViewport } from '../../domain/section-model'
import { useAutoLaunch, useStartupView } from '../../app/startup-prefs'
import { useNotificationPrefs } from '../../app/notification-prefs'
import { useSettingsStore } from '../../app/store'
import { useSettingsNavigationHints } from '../list/useSettingsNavigationHints'

export function useSettingsContentPaneController({ compact = false }: { compact?: boolean } = {}) {
  const selectedSection = useSettingsStore((state) => state.selectedSection)
  const compactLevel = useSettingsStore((state) => state.compactLevel)
  const selectSection = useSettingsStore((state) => state.selectSection)
  const showSectionList = useSettingsStore((state) => state.showSectionList)
  const navigationHints = useSettingsNavigationHints()
  const [runtimeAdvancedOpen, setRuntimeAdvancedOpen] = useState(false)
  const [themePreference, setThemePreference] = useThemePreference()
  const notificationPrefs = useNotificationPrefs((state) => state.prefs)
  const setNotificationPref = useNotificationPrefs((state) => state.setPref)
  const autoLaunch = useAutoLaunch()
  const [startupView, setStartupView] = useStartupView()
  const appUpdate = useAppUpdateStatus()
  const { env: pwaEnv } = usePwaEnvironment()
  const runningTaskCount = useRunningTaskCount()
  const {
    status: updateStatus,
    isChecking: updateChecking,
    refresh: refreshUpdates,
    openReleasePage: openUpdateReleasePage,
  } = appUpdate
  const navigate = useNavigate()
  const shell = getRuntimeShellInfo()

  const checkForUpdates = useCallback(async () => {
    await refreshUpdates(true, 'manual')
  }, [refreshUpdates])

  const openReleasePage = useCallback(async () => {
    await openUpdateReleasePage()
  }, [openUpdateReleasePage])

  const openModelServices = useCallback(() => {
    void navigate({ to: '/$microAppId', params: { microAppId: 'model-services' } })
  }, [navigate])

  const openDeviceApprove = useCallback(() => {
    void navigate({ to: '/device' as never })
  }, [navigate])

  const selectTheme = useCallback((value: ThemePreference) => {
    setThemePreference(value)
  }, [setThemePreference])

  const pwaStatusLabel = pwaEnv.isNativeApp
    ? (pwaEnv.notificationPermission === 'granted' ? '已开通知' : '未开启')
    : pwaEnv.isStandalone
      ? (pwaEnv.notificationPermission === 'granted' ? '主屏幕 · 已开通知' : '已装到主屏幕')
      : pwaEnv.notificationPermission === 'granted'
        ? '已开浏览器通知'
        : '未添加到主屏幕'

  return {
    selectedSection,
    compact,
    compactNavigationItems: getSettingsSectionsForViewport(compact || shell.id !== 'desktop'),
    showSectionList: compactLevel === 'list',
    navigationHints,
    onSelectSection: selectSection,
    onBack: showSectionList,
    runtimeAdvancedOpen,
    setRuntimeAdvancedOpen,
    themePreference,
    notificationPrefs,
    setNotificationPref,
    autoLaunch,
    startupView,
    setStartupView,
    isDesktop: shell.id === 'desktop',
    isNativeApp: pwaEnv.isNativeApp,
    pwaStatusLabel,
    runningTaskCount,
    updateStatus,
    updateChecking,
    releaseAvailable: Boolean(updateStatus.releaseUrl),
    updateCheckedAtLabel: updateStatus.checkedAt
      ? new Date(updateStatus.checkedAt).toLocaleString()
      : null,
    shell: {
      label: shell.label,
      description: shell.description,
      authLabel: shell.authLabel,
    },
    selectTheme,
    checkForUpdates,
    openReleasePage,
    openModelServices,
    openDeviceApprove,
    openPwaGuide: requestOpenPwaGuide,
    openServiceManagement: requestOpenServiceManagement,
  }
}
