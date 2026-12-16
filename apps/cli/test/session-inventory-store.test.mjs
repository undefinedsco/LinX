import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

// The store runtime is injected, so this unit test cannot read login credentials or contact a Pod.
const source = readFileSync(new URL('../src/lib/session-inventory-store.ts', import.meta.url), 'utf8')
const { openInventoryStore } = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`)
const initial = { webId: 'https://example.test/alice/profile/card#me', podUrl: 'https://example.test/alice/', solidSession: {} }
function runtime() {
  let session = initial
  let opened = 0
  let reads = 0
  let writes = 0
  const items = [{ device: 'mini', harness: 'codex', sessionId: '1', updatedAt: 123, archived: false }]
  return {
    setSession(value) { session = value },
    counts: () => ({ opened, reads, writes }),
    items,
    options: {
      session: async () => session,
      open: async (value) => {
        assert.equal(value, initial)
        opened++
        return {
          list: async () => { reads++; return items },
          sync: async (input) => { assert.equal(input, items); writes++; return { written: 1, unchanged: 0 } },
        }
      },
    },
  }
}

test('binds the shared store to the authenticated owner and selected Pod', async () => {
  const fixture = runtime()
  const store = await openInventoryStore(fixture.options)
  assert.equal(store.owner, initial.webId)
  assert.equal(store.podUrl, initial.podUrl)
  assert.equal(await store.list(), fixture.items)
  assert.deepEqual(await store.sync(fixture.items), { written: 1, unchanged: 0 })
  assert.deepEqual(fixture.counts(), { opened: 1, reads: 1, writes: 1 })
})

for (const [label, session] of [
  ['logout', null],
  ['another account', { ...initial, webId: 'https://example.test/bob/#me' }],
  ['another Pod', { ...initial, podUrl: 'https://other.example/alice/' }],
]) {
  test(`stops reads and writes after ${label}`, async () => {
    const fixture = runtime()
    const store = await openInventoryStore(fixture.options)
    fixture.setSession(session)
    await assert.rejects(store.list(), /account changed/)
    await assert.rejects(store.sync(fixture.items), /account changed/)
    assert.deepEqual(fixture.counts(), { opened: 1, reads: 0, writes: 0 })
  })
}

test('requires login and propagates auth and storage failures', async () => {
  const fixture = runtime()
  fixture.setSession(null)
  await assert.rejects(openInventoryStore(fixture.options), /linx login/)
  assert.equal(fixture.counts().opened, 0)
  fixture.options.session = async () => { throw new Error('token service offline') }
  await assert.rejects(openInventoryStore(fixture.options), /token service offline/)
  fixture.options.session = async () => initial
  fixture.options.open = async () => ({ list: async () => { throw new Error('Pod offline') }, sync: async () => { throw new Error('write failed') } })
  const store = await openInventoryStore(fixture.options)
  await assert.rejects(store.list(), /Pod offline/)
  await assert.rejects(store.sync([]), /write failed/)
})
