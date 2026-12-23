/**
 * One operation an executor on the owner's computer (`xpod worker`) asks to be
 * allowed. The Approval names only the kind of operation: commands and paths
 * stay on that computer and never enter the Pod.
 */
const ACTION_PREFIX = 'urn:xpod:acp:permission:'

const TITLES = new Map([
  ['read', '电脑请求读取文件'],
  ['edit', '电脑请求修改文件'],
  ['delete', '电脑请求删除文件'],
  ['move', '电脑请求移动文件'],
  ['search', '电脑请求搜索内容'],
  ['execute', '电脑请求运行命令'],
  ['fetch', '电脑请求访问网络'],
])

export const DEVICE_PERMISSION_NOTICE = '只对这一次有效。具体内容只保留在电脑上，拿不准就拒绝。'

export function isDevicePermission(action: string | null | undefined): boolean {
  return Boolean(action?.startsWith(ACTION_PREFIX))
}

/** Null when the request did not come from an executor on a computer. */
export function devicePermissionTitle(action: string | null | undefined): string | null {
  if (!isDevicePermission(action)) return null
  return TITLES.get(action?.slice(ACTION_PREFIX.length) ?? '') ?? '电脑请求使用工具'
}
