import { describe, expect, it } from 'vitest'
import { hasMatrixRoomMetadata, resolveChatIdentity } from './chat-identity'

const SELF = 'https://alice.example/profile/card#me'
const BOB = 'https://bob.example/profile/card#me'

describe('chat-identity Matrix solo group detection', () => {
  it('classifies a 1-member owner-only Matrix room as group with memberCount >= 1', () => {
    const identity = resolveChatIdentity({
      chat: {
        id: 'matrix-d3b2fa65f06eba56',
        title: 'coroom',
        participants: [SELF],
        metadata: {
          protocol: 'matrix',
          protocols: { matrix: { roomId: '!room1:matrix.example' } },
        },
      },
      selfWebId: SELF,
      isSecretary: false,
      findContact: () => null,
    })

    expect(identity.kind).toBe('group')
    expect(identity.name).toBe('coroom')
    expect(identity.memberCount).toBe(1)
  })

  it('detects Matrix room metadata in object and JSON string shapes', () => {
    expect(hasMatrixRoomMetadata({ protocol: 'matrix' })).toBe(true)
    expect(hasMatrixRoomMetadata({ protocols: { matrix: { roomId: '!abc:hs' } } })).toBe(true)
    expect(hasMatrixRoomMetadata({ sharedRoom: { roomId: '!shared:hs' } })).toBe(true)
    expect(hasMatrixRoomMetadata({ roomId: '!top:hs' })).toBe(true)
    expect(hasMatrixRoomMetadata(JSON.stringify({ protocols: { matrix: { roomId: '!json:hs' } } }))).toBe(true)
    expect(hasMatrixRoomMetadata({ source: 'host-harness' })).toBe(false)
    expect(hasMatrixRoomMetadata(null)).toBe(false)
  })

  it('keeps normal 1:1 conversations as person', () => {
    const identity = resolveChatIdentity({
      chat: {
        id: 'direct-bob',
        title: 'Bob',
        participants: [SELF, BOB],
        metadata: {},
      },
      selfWebId: SELF,
      isSecretary: false,
      findContact: () => ({ id: BOB, name: 'Bob', isAssistant: false, isGroup: false }),
    })

    expect(identity.kind).toBe('person')
    expect(identity.memberCount).toBe(2)
  })
})
