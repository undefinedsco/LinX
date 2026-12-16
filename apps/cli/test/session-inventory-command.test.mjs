import test from 'node:test'
import assert from 'node:assert/strict'
import { inventoryCommand } from '../dist/lib/session-inventory-command.js'

const entry = { harness: 'pi', sessionId: 'one', archived: false, updatedAt: 10 }
const opts = { device: 'mini', mode: 'watch', interval: 30 }
function fixture() {
  const writes = [], output = []
  const store = {
    owner: 'https://example.org/me', podUrl: 'https://example.org/',
    list: async () => [{ ...entry, device: 'book', updatedAt: 12 }, { ...entry, device: 'mini' },
      { ...entry, sessionId: 'child', device: 'mini', subagent: true }],
    async sync(items) { writes.push(items); return { written: items.length, unchanged: 0 } },
  }
  const io = {
    scan: async () => ({ entries: [entry], warnings: [] }),
    open: async () => store, print: value => output.push(value),
    wait: async () => assert.fail('unexpected delay'),
  }
  return { writes, output, store, io }
}

test('scan works without login and never opens the Pod', async () => {
  const { io, output } = fixture()
  await inventoryCommand({ ...opts, mode: 'scan' }, { ...io, open: assert.fail })
  assert.deepEqual(output[0].entries, [entry])
})
test('sync does not print identifiers and requires an explicit device', async () => {
  const { io, output, writes } = fixture()
  await assert.rejects(inventoryCommand({ ...opts, device: '' }, io), /device/)
  await assert.rejects(inventoryCommand({ ...opts, interval: 0 }, io), /interval/)
  await inventoryCommand({ ...opts, mode: 'sync' }, io)
  assert.deepEqual(writes, [[{ ...entry, device: 'mini' }]])
  assert.deepEqual(output, [{ device: 'mini', scanned: 1, warnings: [], written: 1, unchanged: 0 }])
})
test('list combines devices by recency, with opt-in child visibility', async () => {
  const { io, output } = fixture()
  await inventoryCommand({ ...opts, mode: 'list', device: undefined }, io)
  await inventoryCommand({ ...opts, mode: 'list', includeSubagents: true }, io)
  assert.deepEqual(output[0].map(x => x.device), ['book', 'mini'])
  assert.deepEqual(output[1].map(x => x.sessionId), ['one', 'child'])
})
test('watch recovers transport without uploading to a changed account', async () => {
  const { io, store, writes, output } = fixture()
  let n = 0
  io.wait = async ms => { assert.equal(ms, 30000); n++ }
  io.open = async () => {
    if (n === 1) throw Object.assign(new Error('offline'), { code: 'transport' })
    return n >= 3 ? { ...store, podUrl: 'https://other.example.org/' } : store
  }
  await assert.rejects(inventoryCommand(opts, io), /identity changed/)
  assert.equal(writes.length, 2)
  assert.equal(output[1].status, 'unavailable')
})
test('watch stops immediately when auth is rejected', async () => {
  const { io, store } = fixture()
  store.sync = async () => { throw Object.assign(new Error('denied'), { status: 403 }) }
  await assert.rejects(inventoryCommand(opts, io), /denied/)
})
