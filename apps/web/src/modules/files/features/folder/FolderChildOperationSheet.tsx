import { cn } from '@/lib/utils'
import {
  projectFolderChildOperationConfirmChrome,
  projectFolderChildOperationSheetModel,
  type FolderChildOperation,
} from '../../domain/folder/folder-operation-model'

export function FolderChildOperationSheet({
  operation,
  value,
  validationMessage,
  pending,
  confirmDisabled,
  onValueChange,
  onClose,
  onConfirm,
}: {
  operation: FolderChildOperation
  value: string
  validationMessage?: string | null
  pending: boolean
  confirmDisabled: boolean
  onValueChange: (value: string) => void
  onClose: () => void
  onConfirm: (operation: Exclude<FolderChildOperation, null>, value?: string) => void
}) {
  const sheet = projectFolderChildOperationSheetModel(operation)
  if (!operation || !sheet) return null
  const confirmChrome = projectFolderChildOperationConfirmChrome({ sheet, pending })

  return (
    <div
      data-testid="folder-operation-backdrop"
      className="fixed inset-0 z-50 flex items-end justify-center bg-background/60 backdrop-blur-[1px] sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-child-operation-title"
        aria-describedby="folder-child-operation-description"
        className="w-full rounded-t-2xl border border-border/70 bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-popover-foreground shadow-xl sm:w-[min(420px,calc(100vw-32px))] sm:rounded-xl sm:pb-4"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const submittedValue = sheet.requiresInput
              ? new FormData(event.currentTarget).get('folder-child-operation-value')?.toString() ?? value
              : value
            if (confirmDisabled) return
            onConfirm(operation, submittedValue)
          }}
        >
          <div className="space-y-1">
            <h2 id="folder-child-operation-title" className="text-sm font-semibold leading-5">
              {sheet.title}
            </h2>
            <p id="folder-child-operation-description" className="line-clamp-2 break-words text-xs text-muted-foreground">
              {sheet.description}
            </p>
          </div>
          {sheet.requiresInput ? (
            <div className="mt-4 space-y-1.5">
              <label htmlFor="folder-child-operation-input" className="text-[11px] font-medium text-muted-foreground">
                {sheet.inputLabel}
              </label>
              <input
                name="folder-child-operation-value"
                id="folder-child-operation-input"
                autoFocus
                value={value}
                onChange={(event) => onValueChange(event.target.value)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 py-1 text-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-0 sm:h-8"
              />
              {validationMessage ? (
                <p className="text-[11px] text-destructive">{validationMessage}</p>
              ) : null}
            </div>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              className="min-h-11 rounded-md px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-8 sm:min-h-0"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className={cn(
                'min-h-11 rounded-md px-3 text-xs font-medium text-primary-foreground transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 sm:min-h-0',
                sheet.confirmTone === 'destructive' ? 'bg-destructive hover:bg-destructive/90' : 'bg-primary hover:bg-primary/90',
              )}
              disabled={confirmDisabled}
              onClick={(event) => {
                event.preventDefault()
                const form = event.currentTarget.form
                const submittedValue = sheet.requiresInput
                  ? form
                    ? new FormData(form).get('folder-child-operation-value')?.toString() ?? value
                    : value
                  : value
                if (confirmDisabled) return
                onConfirm(operation, submittedValue)
              }}
            >
              {confirmChrome.label}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
