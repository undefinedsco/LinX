import { useCallback, useEffect, useRef, useState } from 'react'

type Props = {
  running: boolean
  draft: string
  clear: () => void
  send: (text: string) => void
  stopCount: number
  disabled?: boolean
}

// The parent keys this local queue by conversation and execution settings.
export function DeferredSend({ running, draft, clear, send, stopCount, disabled }: Props) {
  const [queue, setQueue] = useState<string[]>([])
  const [acceptedStop, setAcceptedStop] = useState(stopCount)
  const [failed, setFailed] = useState(false)
  const sent = useRef(false)
  const paused = failed || acceptedStop !== stopCount
  const sendNext = useCallback(() => {
    if (running || disabled || paused || !queue.length) return
    sent.current = true
    try {
      send(queue[0])
      setQueue(items => items.slice(1))
    } catch {
      sent.current = false
      setFailed(true)
    }
  }, [running, disabled, paused, queue, send])

  useEffect(() => {
    if (running) sent.current = false
    // Relay commands can finish without a visible run. Only a new run or
    // an explicit click may advance the queue after the first append.
    else if (!sent.current) sendNext()
  }, [running, sendNext])

  if (!queue.length && (!running || !draft.trim() || disabled)) return null
  return (
    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
      {queue.length > 0 && (
        <details className="min-w-0 max-w-full">
          <summary className="cursor-pointer">待发送 {queue.length} 条 · 离开会话或切换设置将清空</summary>
          <ol className="max-h-28 overflow-y-auto">
            {queue.map((text, index) => (
              <li key={index} className="flex items-center gap-2 py-1">
                <span className="truncate">{text}</span>
                <button type="button" className="shrink-0" aria-label={`取消排队 第${index + 1}条`}
                  onClick={() => setQueue(items => items.filter((_, i) => i !== index))}>取消排队</button>
              </li>
            ))}
          </ol>
        </details>
      )}
      {failed && queue.length > 0 && <span role="alert">发送失败，消息已保留</span>}
      {!paused && !running && queue.length > 0 && (
        <button type="button" disabled={disabled} onClick={sendNext}>发送下一条</button>
      )}
      {paused && !running && queue.length > 0 && (
        <button type="button" disabled={disabled} onClick={() => { setAcceptedStop(stopCount); setFailed(false) }}>继续发送</button>
      )}
      {running && !disabled && draft.trim() && (
        <button type="button" className="ml-auto p-2 text-sm text-primary" onClick={() => {
          if (!queue.length) {
            setAcceptedStop(stopCount)
            setFailed(false)
          }
          setQueue(items => [...items, draft])
          clear()
        }}>排队发送</button>
      )}
    </div>
  )
}
