import { describe, expect, it } from 'vitest'
import {
  describeSignInStatus,
  encryptAgentSignInCode,
  isAgentSignInAction,
  normalizeSignInCode,
  readAgentSignIn,
  signInStatus,
} from './agent-sign-in'

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const
const NOW = Date.parse('2026-12-22T08:00:00.000Z')

const encode = (value: ArrayBuffer) => Buffer.from(value).toString('base64url')

async function deviceKey() {
  const pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits'])
  return { pair, publicKey: encode(await crypto.subtle.exportKey('raw', pair.publicKey)) }
}

/** The device's side, written out from the shared format. */
async function decrypt(reply: string, pair: CryptoKeyPair): Promise<string> {
  const [version, sender, iv, ciphertext] = reply.split('.')
  expect(version).toBe('v1')
  const senderKey = await crypto.subtle.importKey('raw', Buffer.from(sender, 'base64url'), CURVE, false, [])
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, pair.privateKey, 256)
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode('xpod-acp-sign-in-v1') },
    material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
  )
  return new TextDecoder().decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(iv, 'base64url'), additionalData: await crypto.subtle.exportKey('raw', pair.publicKey) },
    key, Buffer.from(ciphertext, 'base64url'),
  ))
}

const approval = (context: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  action: 'urn:xpod:acp:sign-in:claude',
  target: 'https://alice.example/.data/runs/r1.ttl#r1',
  status: 'pending',
  createdAt: '2026-12-22T07:59:00.000Z',
  context: JSON.stringify(context),
  ...extra,
})

describe('agent sign-in requests', () => {
  it('reads a complete request', async () => {
    const { publicKey } = await deviceKey()
    const context = { type: 'agent-sign-in', url: 'https://claude.com/authorize?x=1', publicKey, expiresAt: NOW, message: '请登录', retry: true }
    expect(readAgentSignIn(approval(context))).toEqual({
      agentName: 'Claude',
      request: { url: context.url, publicKey, expiresAt: NOW, message: '请登录', retry: true },
    })
    expect(readAgentSignIn(approval(context, { action: 'http://www.w3.org/ns/odrl/2/read' }))).toBeNull()
    expect(isAgentSignInAction(null)).toBe(false)
  })

  it('reads the code to type on the page, and only a plain one', async () => {
    const { publicKey } = await deviceKey()
    const codex = { action: 'urn:xpod:acp:sign-in:codex' }
    const context = { type: 'agent-sign-in', url: 'https://auth.openai.com/codex/device', publicKey, userCode: 'ABCD-12345', expiresAt: NOW, message: '' }
    expect(readAgentSignIn(approval(context, codex))?.request).toMatchObject({ url: context.url, userCode: 'ABCD-12345' })
    for (const userCode of ['', 'abc', 'ABCD 12345', '<b>ABCD</b>', 'A'.repeat(33), 12345, null]) {
      expect(readAgentSignIn(approval({ ...context, userCode }, codex))?.request).toBeNull()
    }
  })

  it('never offers a page or key it cannot trust', async () => {
    const { publicKey } = await deviceKey()
    const good = { type: 'agent-sign-in', url: 'https://claude.com/x', publicKey, expiresAt: NOW, message: '' }
    for (const bad of [
      { ...good, url: 'javascript:alert(1)' },
      { ...good, url: 'http://claude.com/x' },
      { ...good, url: 'https://claude.com.evil.example/x' },
      { ...good, url: 'https://claude.com@evil.example/x' },
      { ...good, url: 'https://auth.openai.com/x' },
      { ...good, publicKey: 'AAAA' },
      { ...good, publicKey: '***' },
      { ...good, expiresAt: '2026' },
      { ...good, type: 'other' },
    ]) expect(readAgentSignIn(approval(bad))).toEqual({ agentName: 'Claude', request: null })
    expect(readAgentSignIn(approval(good, { action: 'urn:xpod:acp:sign-in:codex' }))).toEqual({ agentName: 'Codex', request: null })
    expect(readAgentSignIn(approval(good, { action: 'urn:xpod:acp:sign-in:other' }))).toEqual({ agentName: 'other', request: null })
    expect(readAgentSignIn({ action: 'urn:xpod:acp:sign-in:claude', context: null })?.request).toBeNull()
  })

  it('seals the code so only the asking device can read it', async () => {
    const device = await deviceKey()
    const other = await deviceKey()
    const reply = await encryptAgentSignInCode('abc#state', device.publicKey)
    expect(reply).not.toContain('abc')
    expect(await decrypt(reply, device.pair)).toBe('abc#state')
    await expect(decrypt(reply, other.pair)).rejects.toThrow()
    expect(await encryptAgentSignInCode('abc#state', device.publicKey)).not.toBe(reply)
  })

  it('accepts only something that can be a code', () => {
    expect(normalizeSignInCode('  abc#state\n')).toBe('abc#state')
    for (const value of ['', '  ', 'a b', '验证码', 'a'.repeat(2049)]) expect(normalizeSignInCode(value)).toBeNull()
  })

  it('stops waiting once a request ran out or was replaced', () => {
    const context = { type: 'agent-sign-in' }
    const old = approval(context, { expiresAt: new Date(NOW + 1) })
    const next = approval(context, { createdAt: '2026-12-22T07:59:30.000Z', status: 'approved' })
    const otherRun = { ...next, target: 'https://alice.example/.data/runs/r2.ttl#r2' }
    expect(signInStatus(old, [old, otherRun], NOW)).toBe('pending')
    expect(signInStatus(old, [old], NOW + 1)).toBe('expired')
    expect(signInStatus(old, [old, next], NOW)).toBe('cancelled')
    expect(signInStatus(next, [old, next], NOW)).toBe('approved')
  })

  it('does not call a handed-in code a finished login', () => {
    expect(describeSignInStatus('approved')).not.toContain('已登录')
    expect(describeSignInStatus('pending')).toBeNull()
  })
})
