import { describe, expect, it } from 'vitest'
import { resolveHostDraftScope } from './host-draft-scope'
import { createHash, webcrypto } from 'node:crypto'
import { beforeAll } from 'vitest'

beforeAll(() => { Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true }) })

const scope = { accountScope: 'account:pod', chatId: 'chat', threadId: 'placeholder' }
const identity = { podBaseUrl: 'https://pod.example', deviceId: 'device', harnessId: 'codex', nativeSessionId: 'native', sessionKey: '' }
const key = `hs_${createHash('sha256').update('device:codex:native').digest('hex').slice(0, 20)}`

describe('host draft identity', () => {
  it('retains the old scope only for the canonical matching identity', async () => {
    const legacy = { ...scope, threadId: key }
    expect(await resolveHostDraftScope(legacy, { ...identity, sessionKey: key })).toEqual({ scope: legacy, legacyUnverified: false })
    const other = await resolveHostDraftScope(legacy, { ...identity, harnessId: 'other', sessionKey: key })
    expect(other.scope).not.toEqual(legacy)
    expect(other.legacyUnverified).toBe(true)
  })
  it('isolates ambiguous and incomplete keys across identities', async () => {
    const a = await resolveHostDraftScope(scope, { ...identity, sessionKey: 'placeholder' })
    const b = await resolveHostDraftScope(scope, { ...identity, harnessId: 'other', sessionKey: 'placeholder' })
    expect(a.scope).not.toEqual(b.scope)
    expect(a.legacyUnverified).toBe(true)
    const ambiguous = await resolveHostDraftScope({ ...scope, threadId: key }, { ...identity, deviceId: 'device:codex', harnessId: '', nativeSessionId: 'native', sessionKey: key })
    expect(ambiguous.legacyUnverified).toBe(true)
  })
})
