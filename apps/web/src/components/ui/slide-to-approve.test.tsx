import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SlideToApprove } from './slide-to-approve'

function mockTrackWidth(element: HTMLElement, width: number) {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: 48,
      width,
      height: 48,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  })
}

describe('SlideToApprove', () => {
  it('snaps back without confirming when dragged below threshold', () => {
    const onConfirm = vi.fn()
    render(<SlideToApprove label="右滑批准" onConfirm={onConfirm} />)

    const track = screen.getByTestId('slide-to-approve')
    const thumb = screen.getByTestId('slide-to-approve-thumb')
    mockTrackWidth(track, 248) // maxTravel = 200

    fireEvent.pointerDown(thumb, { clientX: 20, pointerId: 1 })
    fireEvent.pointerMove(thumb, { clientX: 120, pointerId: 1 }) // 50%
    fireEvent.pointerUp(thumb, { clientX: 120, pointerId: 1 })

    expect(onConfirm).not.toHaveBeenCalled()
    expect(track).toHaveAttribute('aria-valuenow', '0')
    expect(track).toHaveAttribute('data-confirmed', 'false')
  })

  it('confirms when dragged past the 82% threshold', () => {
    const onConfirm = vi.fn()
    render(<SlideToApprove label="右滑批准" confirmedLabel="已批准" onConfirm={onConfirm} />)

    const track = screen.getByTestId('slide-to-approve')
    const thumb = screen.getByTestId('slide-to-approve-thumb')
    mockTrackWidth(track, 248) // maxTravel = 200

    fireEvent.pointerDown(thumb, { clientX: 20, pointerId: 1 })
    fireEvent.pointerMove(thumb, { clientX: 200, pointerId: 1 }) // 90%
    fireEvent.pointerUp(thumb, { clientX: 200, pointerId: 1 })

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(track).toHaveAttribute('data-confirmed', 'true')
    expect(screen.getByText('已批准')).toBeInTheDocument()
  })

  it('supports keyboard confirmation and ignores input when disabled', () => {
    const onConfirm = vi.fn()
    const { rerender } = render(<SlideToApprove disabled onConfirm={onConfirm} />)

    const track = screen.getByTestId('slide-to-approve')
    fireEvent.keyDown(track, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()

    rerender(<SlideToApprove disabled={false} onConfirm={onConfirm} />)
    fireEvent.keyDown(track, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
