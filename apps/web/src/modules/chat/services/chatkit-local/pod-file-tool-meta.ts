const FILE_TOOLS = [
  'pod_list_files',
  'pod_search_files',
  'pod_read_file',
  'files_create',
  'files_edit',
  'files_write',
  'files_set_cell',
  'files_add_column',
] as const

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function isPodFileTool(name: string): boolean {
  return (FILE_TOOLS as readonly string[]).includes(name)
}

/** The file a call touches; the chat shows it as a file message (with keep / undo). */
export function podFileToolTarget(name: string, args: Record<string, unknown>): string | null {
  if (!isPodFileTool(name)) return null
  return str(name === 'files_set_cell' || name === 'files_add_column' ? args.document : args.uri) ?? null
}
