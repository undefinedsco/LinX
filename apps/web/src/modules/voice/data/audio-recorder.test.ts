import { afterEach, describe, expect, it, vi } from 'vitest'
import { startAudioRecording } from './audio-recorder'

describe('startAudioRecording', () => {
  const originalMediaDevices = navigator.mediaDevices
  const originalMediaRecorder = globalThis.MediaRecorder

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: originalMediaDevices,
      configurable: true,
    })
    globalThis.MediaRecorder = originalMediaRecorder
  })

  it('stops MediaStream tracks if MediaRecorder constructor throws', async () => {
    const stopTrack = vi.fn()
    const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream

    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
      configurable: true,
    })

    globalThis.MediaRecorder = class BrokenMediaRecorder {
      constructor() {
        throw new Error('unsupported codec')
      }
    } as unknown as typeof MediaRecorder

    await expect(startAudioRecording()).rejects.toThrow('unsupported codec')
    expect(stopTrack).toHaveBeenCalledTimes(1)
  })
})
