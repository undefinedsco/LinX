import { describe, expect, it } from 'vitest'
import { VoiceprintStatus, type VoiceprintInsert, type VoiceprintRow, type VoiceprintUpdate } from '@undefineds.co/models'
import {
  claimVoiceprint,
  createVoiceprint,
  deleteVoiceprint,
  hashAudioSampleSha256,
  listVoiceprints,
  revokeVoiceprintRecord,
  updateVoiceprintRecord,
  type VoiceprintDatabase,
} from './voiceprint-service'

function createInMemoryVoiceprintDb(): VoiceprintDatabase & { store: Map<string, VoiceprintRow> } {
  const store = new Map<string, VoiceprintRow>()
  return {
    store,
    select() {
      return {
        from() {
          return {
            async execute() {
              return [...store.values()]
            },
          }
        },
      }
    },
    insert() {
      return {
        values(values: VoiceprintInsert) {
          const row = { ...values } as VoiceprintRow
          return {
            async execute() {
              store.set(row.id, row)
              return row
            },
          }
        },
      }
    },
    async findById(_resource, id: string) {
      return store.get(id) ?? null
    },
    async updateById(_resource, id: string, patch: VoiceprintUpdate) {
      const existing = store.get(id)
      if (!existing) return null
      const next = { ...existing, ...patch } as VoiceprintRow
      store.set(id, next)
      return next
    },
    async deleteById(_resource, id: string) {
      store.delete(id)
    },
  }
}

describe('voiceprint-service', () => {
  it('supports CRUD via drizzle-solid voiceprintResource and filters by contactUri', async () => {
    const db = createInMemoryVoiceprintDb()
    const contactA = 'https://example.invalid/.data/contacts/person_alice.ttl'
    const contactB = 'https://example.invalid/.data/contacts/person_bob.ttl'

    const owner = await createVoiceprint(db, {
      id: 'owner-1.ttl',
      isOwner: true,
      commandAuthorized: true,
      label: '我的主声纹',
      modelId: 'cam++-speaker-v1',
      embeddingHash: 'abc123',
      sampleCount: 2,
    })
    expect(owner.status).toBe(VoiceprintStatus.UNCLAIMED)
    expect(owner.commandAuthorized).toBe(true)

    const alice = await createVoiceprint(db, {
      id: 'alice-1.ttl',
      contactUri: contactA,
      label: 'Alice',
      modelId: 'cam++-speaker-v1',
    })
    expect(alice.contact).toBe(contactA)
    expect(alice.status).toBe(VoiceprintStatus.CLAIMED)
    expect(alice.commandAuthorized).toBe(false)

    await createVoiceprint(db, {
      id: 'bob-1.ttl',
      contactUri: contactB,
      label: 'Bob',
      modelId: 'cam++-speaker-v1',
    })

    expect(await listVoiceprints(db)).toHaveLength(3)
    expect((await listVoiceprints(db, { contactUri: contactA })).map((row) => row.id)).toEqual(['alice-1.ttl'])
    expect((await listVoiceprints(db, { isOwner: true })).map((row) => row.id)).toEqual(['owner-1.ttl'])

    const updated = await updateVoiceprintRecord(db, 'alice-1.ttl', { label: 'Alice (更新)' })
    expect(updated?.label).toBe('Alice (更新)')

    const claimed = await claimVoiceprint(db, {
      id: 'owner-1.ttl',
      contact: contactA,
      isOwner: true,
      commandAuthorized: true,
    })
    expect(claimed?.status).toBe(VoiceprintStatus.CLAIMED)
    expect(claimed?.contact).toBe(contactA)

    const revoked = await revokeVoiceprintRecord(db, 'owner-1.ttl')
    expect(revoked?.status).toBe(VoiceprintStatus.REVOKED)
    expect(revoked?.commandAuthorized).toBe(false)

    await deleteVoiceprint(db, 'bob-1.ttl')
    expect(await listVoiceprints(db)).toHaveLength(2)
  })

  it('rejects commandAuthorized=true for non-owner voiceprints', async () => {
    const db = createInMemoryVoiceprintDb()
    await expect(createVoiceprint(db, {
      contactUri: 'https://example.invalid/.data/contacts/person_guest.ttl',
      isOwner: false,
      commandAuthorized: true,
      modelId: 'cam++-speaker-v1',
    })).rejects.toThrow('isOwner')
  })

  it('computes a deterministic SHA-256 hex digest for audio sample metadata', async () => {
    const digest = await hashAudioSampleSha256(new Blob(['hello'], { type: 'text/plain' }))
    expect(digest).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
  })
})
