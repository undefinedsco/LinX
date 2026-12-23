export type AgentAiRuntimeLocation = 'client' | 'server'
export type AgentReasoningEffort = 'auto' | 'none' | 'low' | 'medium' | 'high'
export type WireReasoningEffort = 'none' | 'low' | 'medium' | 'high'

export const DEFAULT_AGENT_AI_RUNTIME_LOCATION: AgentAiRuntimeLocation = 'client'
export const DEFAULT_AGENT_REASONING_EFFORT: AgentReasoningEffort = 'auto'

export function normalizeAgentAiRuntimeLocation(value: unknown): AgentAiRuntimeLocation {
  return value === 'server' ? 'server' : DEFAULT_AGENT_AI_RUNTIME_LOCATION
}

export function normalizeAgentReasoningEffort(value: unknown): AgentReasoningEffort {
  if (value === 'off' || value === 'none') return 'none'
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'auto') {
    return value
  }
  return DEFAULT_AGENT_REASONING_EFFORT
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readAgentAiRuntimeLocation(metadata: unknown): AgentAiRuntimeLocation {
  if (!isRecord(metadata)) {
    return DEFAULT_AGENT_AI_RUNTIME_LOCATION
  }

  const linx = metadata.linx
  if (!isRecord(linx)) {
    return DEFAULT_AGENT_AI_RUNTIME_LOCATION
  }

  return normalizeAgentAiRuntimeLocation(linx.aiRuntimeLocation)
}

export function readAgentReasoningEffort(metadata: unknown): AgentReasoningEffort {
  if (!isRecord(metadata)) {
    return DEFAULT_AGENT_REASONING_EFFORT
  }

  const linx = metadata.linx
  if (!isRecord(linx)) {
    return DEFAULT_AGENT_REASONING_EFFORT
  }

  return normalizeAgentReasoningEffort(linx.reasoningEffort)
}

export function writeAgentAiRuntimeLocationMetadata(
  metadata: unknown,
  runtimeLocation: AgentAiRuntimeLocation,
): Record<string, unknown> {
  const base = isRecord(metadata) ? { ...metadata } : {}
  const currentLinx = isRecord(base.linx) ? base.linx : {}

  return {
    ...base,
    linx: {
      ...currentLinx,
      aiRuntimeLocation: normalizeAgentAiRuntimeLocation(runtimeLocation),
    },
  }
}

export function writeAgentReasoningEffortMetadata(
  metadata: unknown,
  reasoningEffort: AgentReasoningEffort,
): Record<string, unknown> {
  const base = isRecord(metadata) ? { ...metadata } : {}
  const currentLinx = isRecord(base.linx) ? base.linx : {}

  return {
    ...base,
    linx: {
      ...currentLinx,
      reasoningEffort: normalizeAgentReasoningEffort(reasoningEffort),
    },
  }
}

export function resolveWireReasoningEffort(
  effort: AgentReasoningEffort | string | null | undefined,
  model?: string | null,
): WireReasoningEffort | undefined {
  const normalized = normalizeAgentReasoningEffort(effort)
  if (normalized !== 'auto') {
    return normalized
  }
  const bareModel = (model ?? '').trim().toLowerCase().replace(/^undefineds\//u, '')
  if (bareModel === 'linx-lite') {
    return 'none'
  }
  return undefined
}

export function describeAgentWorkspaceAccess(runtimeLocation: AgentAiRuntimeLocation): string {
  if (runtimeLocation === 'server') {
    return '在你的空间服务上运行：关掉这台设备也能继续。'
  }

  return '在这台设备上运行：设备关掉时会暂停，读写你的空间仍按你的授权来。'
}

export function describeAgentReasoningEffort(effort: AgentReasoningEffort): string {
  switch (effort) {
    case 'none':
      return '关闭思考过程，回复最快，适合日常对话。'
    case 'low':
      return '轻度思考，兼顾响应速度与基础推理。'
    case 'medium':
      return '中等思考，适合方案讨论与多步分析。'
    case 'high':
      return '深度思考，适合复杂排查与长链路推理，首字等待更久。'
    default:
      return '轻量模型（linx-lite）默认关闭长思考以保证秒回，其他模型保持默认。'
  }
}
