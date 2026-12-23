import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { TARGETS } from '../.github/scripts/production-deploy.mjs'

export function section(manifest) {
  const { version, updated_at, ai_gateway: { ipv4, upcoming, retiring } } = manifest
  assert.equal(version, 1)
  assert.match(updated_at, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(new Date(updated_at).toISOString().slice(0, 10), updated_at)
  assert.ok(ipv4.length > 0)
  const rows = [`Last updated: ${updated_at}`, '| Status | IPv4 addresses |\n| --- | --- |']
  for (const [label, ips] of [['Active', ipv4], ['Upcoming', upcoming], ['Retiring', retiring]]) {
    assert.ok(Array.isArray(ips) && new Set(ips).size === ips.length)
    for (const cidr of ips) assert.ok(cidr.endsWith('/32') && isIPv4(cidr.slice(0, -3)), 'Expected IPv4 /32')
    rows.push(`| ${label} | ${ips.map(ip => '`' + ip + '`').join(', ') || 'None'} |`)
  }
  assert.ok(retiring.every(ip => ipv4.includes(ip)) && upcoming.every(ip => !ipv4.includes(ip)))
  return rows[0] + '\n\n' + rows.slice(1).join('\n')
}

export function renderGuide(docs, manifest) {
  const start = '{/* gateway-ips:start */}'
  const end = '{/* gateway-ips:end */}'
  const from = docs.indexOf(start)
  const to = docs.indexOf(end)
  assert.ok(from >= 0 && to > from && from === docs.lastIndexOf(start) && to === docs.lastIndexOf(end), 'Expected one Gateway IP block in the MDX guide')
  return `${docs.slice(0, from + start.length)}\n\n${section(manifest)}\n\n${docs.slice(to)}`
}

export function verifyAssignment(manifest, assignment) {
  assert.equal(assignment.type, 'dedicated', 'Expected dedicated outbound IPs')
  assert.deepEqual(assignment.ips.map(ip => `${ip}/32`).sort(), [...manifest.ai_gateway.ipv4].sort(), 'Gateway IPs differ from the published allowlist')
}

if (import.meta.main) {
  const manifest = JSON.parse(await readFile('ee/apps/landing/public/ips.json', 'utf8'))
  const path = 'packages/docs/start-here/outbound-network-access.mdx'
  const docs = await readFile(path, 'utf8')
  const rendered = renderGuide(docs, manifest)
  if (process.argv.includes('--write')) await writeFile(path, rendered)
  else assert.ok(docs === rendered, 'Run node scripts/gateway-ips.mjs --write')
  if (process.argv.includes('--live')) {
    const token = process.env.RENDER_API_KEY
    assert.ok(token, 'Render access is required')
    const url = `https://api.render.com/v1/services/${TARGETS['inference-private'].id}/outbound-ips`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15000) })
    assert.ok(response.ok, `Render returned ${response.status}`)
    verifyAssignment(manifest, await response.json())
    const published = await fetch('https://openworklabs.com/ips.json', { signal: AbortSignal.timeout(15000) })
    assert.ok(published.ok, `Published manifest returned ${published.status}`)
    assert.deepEqual(await published.json(), manifest, 'Published manifest differs from the repository')
  }
}
