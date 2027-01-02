import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FolderChildOperationSheet } from './FolderChildOperationSheet'

function renderSheet(onConfirm = vi.fn(), value = '', onClose = vi.fn()) {
  render(
    <FolderChildOperationSheet
      operation={{ type: 'create-folder' }}
      value={value}
      pending={false}
      confirmDisabled={false}
      onValueChange={vi.fn()}
      onClose={onClose}
      onConfirm={onConfirm}
    />,
  )
  return { onConfirm, onClose }
}

describe('FolderChildOperationSheet', () => {
  it('autofocuses the name input when the create-folder sheet opens', () => {
    renderSheet()
    expect(screen.getByLabelText('名称')).toHaveFocus()
  })

  it('submits the typed name on form submit (Enter)', () => {
    const { onConfirm } = renderSheet(vi.fn(), '项目')
    const input = screen.getByLabelText('名称') as HTMLInputElement
    fireEvent.submit(input.form!)
    expect(onConfirm).toHaveBeenCalledWith({ type: 'create-folder' }, '项目')
  })

  it('renders as a modal dialog and closes on backdrop click or Escape', () => {
    const onClose = vi.fn()
    renderSheet(vi.fn(), '项目', onClose)

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')

    fireEvent.click(dialog)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('folder-operation-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
