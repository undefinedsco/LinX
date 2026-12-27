/**
 * Browser Web Audio / MediaRecorder sampling helper with graceful degradation.
 *
 * Only captures real user microphone input when supported and permitted.
 * Never fabricates audio blobs or voiceprint embeddings.
 */

export interface AudioRecordingSupport {
  supported: boolean
  reason?: string
}

export interface ActiveAudioRecording {
  stop: () => Promise<Blob>
  cancel: () => void
}

export function checkAudioRecordingSupport(): AudioRecordingSupport {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      supported: false,
      reason: '当前浏览器不支持麦克风采集（缺少 navigator.mediaDevices.getUserMedia）。仍可填写元数据或上传音频样本。',
    }
  }
  if (typeof MediaRecorder === 'undefined') {
    return {
      supported: false,
      reason: '当前浏览器不支持 MediaRecorder 录音。仍可填写元数据或上传音频样本。',
    }
  }
  return { supported: true }
}

export function describeRecordingError(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '未获得麦克风权限，请在浏览器设置中允许麦克风访问后重试。'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的麦克风设备。'
  }
  if (name === 'NotReadableError') {
    return '麦克风正被其他应用占用，请关闭后重试。'
  }
  return error instanceof Error && error.message
    ? error.message
    : '启动录音失败，请检查设备与权限后重试。'
}

export async function startAudioRecording(): Promise<ActiveAudioRecording> {
  const support = checkAudioRecordingSupport()
  if (!support.supported) {
    throw new Error(support.reason ?? '当前浏览器不支持录音。')
  }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (error) {
    throw new Error(describeRecordingError(error))
  }

  const stopTracks = () => {
    stream.getTracks().forEach((track) => track.stop())
  }

  const chunks: Blob[] = []
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data)
    }
    recorder.start()
  } catch (error) {
    stopTracks()
    throw new Error(describeRecordingError(error))
  }

  return {
    stop: () => new Promise<Blob>((resolve, reject) => {
      if (recorder.state === 'inactive') {
        stopTracks()
        resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
        return
      }
      recorder.onstop = () => {
        stopTracks()
        resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
      }
      recorder.onerror = () => {
        stopTracks()
        reject(new Error('录音过程中发生错误，请重试。'))
      }
      recorder.stop()
    }),
    cancel: () => {
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } finally {
        stopTracks()
      }
    },
  }
}
