import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startComputerBridge } from './bridge.mjs'

const owner = 'fake-org:fake-user'
const token = 'local-bridge-test-token'

test('rejects an overridden runtime database before opening a listener', async () => {
  const previous = process.env.OPENWORK_RUNTIME_DB
  process.env.OPENWORK_RUNTIME_DB = '/not-used'
  try {
    await assert.rejects(startComputerBridge({ root: '/not-used', owner, token }), /Unset OPENWORK_RUNTIME_DB/)
  } finally {
    if (previous === undefined) delete process.env.OPENWORK_RUNTIME_DB
    else process.env.OPENWORK_RUNTIME_DB = previous
  }
})

test('local bridge isolates guests and persists exact call receipts', { skip: process.env.OPENWORK_CHAT_BRIDGE_LIVE !== '1', timeout: 150_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'openwork-chat-bridge-'))
  let bridge
  const request = async (path, body, author = owner, bearer = token) => {
    const response = await fetch(`${bridge.url}${path}`, {
      headers: { authorization: `Bearer ${bearer}`, 'x-openwork-chat-owner': author, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    })
    return { status: response.status, body: await response.json() }
  }
  const call = (callId, computerId = 'laptop', tool = 'read', input = { path: '/shared/notes.txt' }) => ({
    sessionId: 'ses_test', callId, computerId, revision: `rev_${computerId}`, call: { tool, input },
  })
  try {
    bridge = await startComputerBridge({ root, owner, token })
    assert.equal(new URL(bridge.url).hostname, '127.0.0.1')
    assert.equal((await request('/computers', null, 'fake-org:other')).status, 401)
    assert.equal((await request('/computers', null, owner, 'wrong')).status, 401)
    assert.deepEqual((await request('/computers')).body.computers, [
      { id: 'laptop', label: 'Laptop', online: true, folder: '/shared' },
      { id: 'studio', label: 'Studio', online: true, folder: '/shared' },
    ])
    const laptop = join(root, 'Laptop', 'shared', 'notes.txt')
    const studio = join(root, 'Studio', 'shared', 'notes.txt')
    await writeFile(laptop, 'laptop witness')
    await writeFile(studio, 'studio witness')
    const read = call('read-laptop')
    assert.match((await request('/execute', read)).body.output, /laptop witness/)
    assert.match((await request('/execute', call('read-studio', 'studio'))).body.output, /studio witness/)
    assert.equal((await request('/execute', call('read-laptop', 'studio'))).body.error, 'call_conflict')
    assert.equal((await request('/execute', call('outside', 'laptop', 'read', { path: '/unshared/file' }))).status, 403)
    assert.equal((await request('/execute', call('traversal', 'laptop', 'read', { path: '/shared/../notes.txt' }))).status, 400)
    await symlink(studio, join(root, 'Laptop', 'shared', 'link'))
    assert.equal((await request('/execute', call('symlink', 'laptop', 'read', { path: '/shared/link' }))).body.error, 'linked_path')
    const write = await request('/execute', call('update', 'laptop', 'write', { path: '/shared/notes.txt', content: 'laptop changed' }))
    assert.equal(write.status, 200, JSON.stringify(write.body))
    assert.equal(await readFile(laptop, 'utf8'), 'laptop changed')
    assert.equal(await readFile(studio, 'utf8'), 'studio witness')
    const command = await request('/execute', call('shell-local', 'studio', 'shell', { cwd: '/shared', command: 'cat notes.txt' }))
    assert.equal(command.status, 200, JSON.stringify(command.body))
    assert.match(command.body.output, /studio witness/)
    const edit = await request('/execute', call('edit-local', 'laptop', 'edit', { path: '/shared/notes.txt', oldString: 'changed', newString: 'edited' }))
    assert.equal(edit.status, 200, JSON.stringify(edit.body))
    assert.equal(await readFile(laptop, 'utf8'), 'laptop edited')
    for (const [tool, pattern] of [['glob', '*.txt'], ['grep', 'laptop edited']]) {
      const search = await request('/execute', call(tool, 'laptop', tool, { path: '/shared', pattern }))
      assert.equal(search.status, 200, JSON.stringify(search.body))
      assert.match(search.body.output, /notes\.txt/)
    }
    bridge.setOnline('studio', false)
    assert.equal((await request('/execute', call('offline', 'studio'))).body.error, 'offline')
    bridge.setAllowed('laptop', false)
    assert.deepEqual((await request('/computers')).body.computers.map(c => c.id), ['studio'])
    assert.equal((await request('/execute', read)).body.error, 'source_not_allowed')
    await bridge.close()
    bridge = await startComputerBridge({ root, owner, token })
    assert.match((await request('/execute', read)).body.output, /laptop witness/)
    assert.match((await request('/execute', call('read-changed'))).body.output, /laptop edited/)
  } finally {
    await bridge?.close()
    await rm(root, { recursive: true, force: true })
  }
})
