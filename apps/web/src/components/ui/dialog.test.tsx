import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'

describe('DialogContent', () => {
  it('scrolls vertically within viewport height by default on center dialogs', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="center-dialog">
          <DialogTitle>表单弹窗</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const content = screen.getByTestId('center-dialog')
    expect(content.className).toContain('max-h-[calc(100dvh-2rem)]')
    expect(content.className).toContain('overflow-y-auto')
  })

  it('lets full-height flex dialogs override overflow-y-auto with overflow-hidden', () => {
    render(
      <Dialog open>
        <DialogContent
          data-testid="flex-dialog"
          className="flex h-[min(720px,calc(100dvh-24px))] flex-col overflow-hidden p-0"
        >
          <DialogTitle>内部滚动弹窗</DialogTitle>
          <DialogDescription>描述</DialogDescription>
        </DialogContent>
      </Dialog>,
    )

    const content = screen.getByTestId('flex-dialog')
    expect(content.className).toContain('overflow-hidden')
    expect(content.className).not.toContain('overflow-y-auto')
  })
})
