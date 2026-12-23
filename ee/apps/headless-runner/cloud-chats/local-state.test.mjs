import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openLocalState } from './local-state.mjs'

async function profile(t) {
  const root = await mkdtemp(join(tmpdir(), 'ow-chat-state-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('the same directory holds one launcher lock and restores only its original local database', async t => {
  const root = await profile(t)
  const initial = await openLocalState(root, 'local-test')
  try {
    assert.equal(initial.database.resume, false)
    await assert.rejects(openLocalState(root, 'local-test'), /already running/)
    await initial.save({ orgId: 'org_fixture', userId: 'usr_fixture', webPort: 45123, email: 'demo@example.test',
      auth: 'fixture', encryption: 'fixture', password: 'fixture' })
    assert.equal((await stat(join(root, 'profile.json'))).mode & 0o777, 0o600)
  } finally { initial.close() }
  await assert.rejects(openLocalState(root, 'different-model'), /same model/)
  const reopened = await openLocalState(root, 'local-test')
  try {
    assert.deepEqual(reopened.database, { name: initial.database.name, resume: true })
    assert.equal(reopened.saved.webPort, 45123)
    assert.equal(reopened.saved.userId, 'usr_fixture')
  } finally { reopened.close() }
})

test('missing or incomplete identity never opens an existing directory as a new account', async t => {
  const root = await profile(t)
  await writeFile(join(root, 'existing-note.txt'), 'untouched')
  await assert.rejects(openLocalState(root, 'local-test'), /new private directory/)
  await writeFile(join(root, 'profile.json'), '{}', { mode: 0o600 })
  await assert.rejects(openLocalState(root, 'local-test'), /Incomplete local profile/)
})
