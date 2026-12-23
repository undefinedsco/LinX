type UserMessagePersistedListener = () => void

let userMessagePersistedVersion = 0
const listeners = new Set<UserMessagePersistedListener>()

export function getUserMessagePersistedVersion(): number {
  return userMessagePersistedVersion
}

export function notifyUserMessagePersisted(): void {
  userMessagePersistedVersion += 1
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Ignore subscriber errors so message persistence never fails.
    }
  }
}

export function subscribeUserMessagePersisted(listener: UserMessagePersistedListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetUserMessagePersistedStateForTest(): void {
  userMessagePersistedVersion = 0
  listeners.clear()
}
