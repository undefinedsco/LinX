import { describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { VoiceprintManagerPanel } from './VoiceprintManagerPanel'

const mockDb = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  findById: vi.fn(),
  updateById: vi.fn(),
  deleteById: vi.fn(),
}))

const mockListVoiceprints = vi.hoisted(() => vi.fn(async () => []))

vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ status: 'ready', db: mockDb }),
}))

vi.mock('../data/voiceprint-service', () => ({
  listVoiceprints: (...args: unknown[]) => mockListVoiceprints(...args),
  createVoiceprint: vi.fn(),
  deleteVoiceprint: vi.fn(),
  revokeVoiceprintRecord: vi.fn(),
  hashAudioSampleSha256: vi.fn(),
}))

describe('VoiceprintManagerPanel', () => {
  it('filters owner voiceprints when defaultIsOwner is set without contactUri', async () => {
    mockListVoiceprints.mockClear()
    render(<VoiceprintManagerPanel title="我的声纹（本人）" defaultIsOwner />)

    await waitFor(() => {
      expect(mockListVoiceprints).toHaveBeenCalledWith(mockDb, { isOwner: true })
    })
  })

  it('filters by contactUri when viewing a contact', async () => {
    mockListVoiceprints.mockClear()
    const contactIri = 'https://me.example/.data/contacts/person_1.ttl'
    render(<VoiceprintManagerPanel title="联系人声纹" contactUri={contactIri} contactName="Alice" />)

    await waitFor(() => {
      expect(mockListVoiceprints).toHaveBeenCalledWith(mockDb, { contactUri: contactIri })
    })
  })
})
