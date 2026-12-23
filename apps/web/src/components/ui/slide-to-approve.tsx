import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { triggerNativeHaptic } from '@/lib/pwa/capacitor-bridge'
import { cn } from '@/lib/utils'

export interface SlideToApproveProps {
  /** Prompt shown inside the slider track before confirmation. */
  label?: string
  /** Prompt shown once dragged past the confirmation threshold. */
  confirmedLabel?: string
  /** Optional risk badge hint for accessibility. */
  ariaLabel?: string
  disabled?: boolean
  busy?: boolean
  onConfirm: () => void
  className?: string
}

const CONFIRM_THRESHOLD = 0.82
const THUMB_SIZE_PX = 40
const TRACK_PADDING_PX = 4

/**
 * Tactile horizontal Slide-to-Approve bar for irreversible high-risk actions on
 * mobile touchscreens (delete, git push, deploy, spend, key changes).
 * Prevents accidental single-tap approvals without interrupting with extra modals.
 */
export function SlideToApprove({
  label = '向右滑动以批准这一次',
  confirmedLabel = '已确认，正在执行…',
  ariaLabel,
  disabled = false,
  busy = false,
  onConfirm,
  className,
}: SlideToApproveProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const startXRef = useRef(0)
  const maxTravelRef = useRef(1)
  const [progress, setProgress] = useState(0)
  const [confirmed, setConfirmed] = useState(false)

  const isLocked = disabled || busy || confirmed

  const triggerConfirm = useCallback(() => {
    setProgress(1)
    setConfirmed(true)
    triggerNativeHaptic('success')
    onConfirm()
  }, [onConfirm])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (isLocked) return
    const track = trackRef.current
    if (!track) return
    const rect = track.getBoundingClientRect()
    const maxTravel = Math.max(1, rect.width - THUMB_SIZE_PX - TRACK_PADDING_PX * 2)
    maxTravelRef.current = maxTravel
    startXRef.current = event.clientX
    draggingRef.current = true
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // jsdom / synthetic pointer events may not have an active pointerId
      }
    }
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || isLocked) return
    const delta = Math.max(0, event.clientX - startXRef.current)
    const next = Math.min(1, delta / maxTravelRef.current)
    setProgress(next)
  }

  const finishDrag = (finalClientX?: number) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    const finalProgress = typeof finalClientX === 'number'
      ? Math.min(1, Math.max(0, (finalClientX - startXRef.current) / maxTravelRef.current))
      : progress
    if (finalProgress >= CONFIRM_THRESHOLD && !isLocked) {
      triggerConfirm()
    } else if (!confirmed) {
      setProgress(0)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isLocked) return
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'End') {
      event.preventDefault()
      triggerConfirm()
    }
  }

  const percent = Math.round(progress * 100)

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={isLocked ? -1 : 0}
      aria-label={ariaLabel ?? label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-disabled={isLocked || undefined}
      data-testid="slide-to-approve"
      data-confirmed={confirmed ? 'true' : 'false'}
      onKeyDown={handleKeyDown}
      className={cn(
        'relative flex h-12 w-full select-none items-center overflow-hidden rounded-xl border border-destructive/35 bg-card p-1 transition-colors focus-visible:outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring',
        isLocked && 'opacity-75',
        className,
      )}
    >
      {/* Progress fill */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 bg-destructive/15 transition-[width] duration-75"
        style={{ width: `${Math.max(0, percent)}%` }}
      />

      {/* Centered prompt label */}
      <span
        aria-hidden="true"
        className="pointer-events-none relative z-10 w-full pl-11 pr-3 text-center text-xs font-medium text-foreground/85"
      >
        {busy || confirmed ? confirmedLabel : label}
      </span>

      {/* Draggable thumb */}
      <div
        data-testid="slide-to-approve-thumb"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event.clientX)}
        onPointerCancel={() => finishDrag()}
        className={cn(
          'absolute top-1 z-20 flex h-10 w-10 touch-none items-center justify-center rounded-lg shadow-sm transition-[left] duration-75',
          confirmed ? 'bg-success text-success-foreground' : 'bg-destructive text-destructive-foreground',
          !isLocked && 'cursor-grab active:cursor-grabbing',
        )}
        style={{
          left: `calc(${TRACK_PADDING_PX}px + ${progress} * (100% - ${THUMB_SIZE_PX + TRACK_PADDING_PX * 2}px))`,
        }}
      >
        {confirmed ? (
          <Check className="h-5 w-5" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        )}
      </div>
    </div>
  )
}
