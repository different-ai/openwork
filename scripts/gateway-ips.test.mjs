import assert from 'node:assert/strict'
import test from 'node:test'
import { section, verifyAssignment } from './gateway-ips.mjs'

const ipv4 = ['192.0.2.1/32', '192.0.2.2/32']
const list = { version: 1, updated_at: '2026-12-14', ai_gateway: { ipv4, upcoming: ['192.0.2.3/32'], retiring: [ipv4[0]] } }

test('active IPs include retiring but not upcoming addresses; ordering does not matter', () => {
  assert.match(section(list), /Upcoming.*192.0.2.3/)
  verifyAssignment(list, { type: 'dedicated', ips: ['192.0.2.2', '192.0.2.1'] })
  for (const type of ['shared', 'dedicated']) assert.throws(() => verifyAssignment(list, { type, ips: ['192.0.2.2'] }))
  assert.throws(() => verifyAssignment(list, { type: 'shared', ips: ['192.0.2.1', '192.0.2.2'] }))
})

test('reject empty, broad, duplicate or contradictory published ranges', () => {
  for (const invalid of [{ ipv4: [] }, { upcoming: ['0.0.0.0/0'] }, { ipv4: [...ipv4, ...ipv4] }, { retiring: ['192.0.2.3/32'] }, { upcoming: ipv4 }]) {
    assert.throws(() => section({ ...list, ai_gateway: { ...list.ai_gateway, ...invalid } }))
  }
})
