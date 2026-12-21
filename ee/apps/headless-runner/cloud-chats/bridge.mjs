import { createHash, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createComputers, computerActionForToolCall, insideSharedFolder, refusal } from '../../../../packages/computers/src/index.ts'
import { COMPUTER_TOOL_CALL_MAX_BYTES, computerToolCallSchema } from '../../../../packages/types/src/den/computers.ts'
import { runIncomingAssignment } from '../../../../apps/server/src/computers/incoming-runner.ts'
import { createIncomingSandbox } from '../../../../apps/server/src/computers/incoming-sandbox.ts'
import { loadSandboxImageSdk, sandboxImagePin } from '../../../../apps/server/src/packaged-sandbox-assets.ts'

const shared = '/shared'
const metadata = /^[\x21-\x7e]{1,512}$/
const maxRequestBytes = COMPUTER_TOOL_CALL_MAX_BYTES + 4096
const digest = value => createHash('sha256').update(value).digest('hex')
const failure = (status, error, message) => ({ status, body: { error, message } })
const success = body => ({ status: 200, body })
const unknownOutcome = () => failure(409, 'outcome_unknown', 'This tool call may already have run. Check the selected computer before trying again.')

async function ownDirectory(path) {
  await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) {
    throw new Error('The local Computer bridge requires real, disposable directories.')
  }
  return path
}

async function readCommand(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > maxRequestBytes) return null
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (Object.keys(data).length !== 5 || !['sessionId', 'computerId', 'revision', 'callId'].every(key =>
      typeof data[key] === 'string' && metadata.test(data[key]))) return null
    const call = computerToolCallSchema.safeParse(data.call)
    return call.success ? { ...data, call: call.data } : null
  } catch {
    return null
  }
}

function translatedCall(folder, call) {
  const key = call.tool === 'shell' ? 'cwd' : 'path'
  const path = call.input[key]
  if (!insideSharedFolder(path, [shared])) return null
  return computerToolCallSchema.safeParse({ tool: call.tool, input: { ...call.input, [key]: folder + path.slice(shared.length) } }).data
}

async function usesLinkedPath(folder, path) {
  if (await realpath(folder) !== folder) return true
  let current = folder
  for (const part of path.slice(folder.length).split('/').filter(Boolean)) {
    current = join(current, part)
    const entry = await lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!entry) return false
    if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink !== 1)) return true
  }
  return false
}

async function verifyPinnedImage() {
  const pin = sandboxImagePin()
  const sdk = await loadSandboxImageSdk()
  const image = await sdk.Image.get(pin.reference)
  if (image.manifestDigest !== pin.manifestDigest) throw new Error('Wrong sandbox guest image')
}

export async function startComputerBridge(
  { root, owner, token, port = 0, authorize = async () => true },
  { createSandbox = createIncomingSandbox, verifyImage = verifyPinnedImage } = {},
) {
  if (typeof owner !== 'string' || !/^[^:\s]+:[^:\s]+$/.test(owner) || !metadata.test(owner)
    || typeof token !== 'string' || !metadata.test(token) || !isAbsolute(root) || root === '/') {
    throw new Error('A local owner, bearer token, and absolute disposable root are required.')
  }
  if (process.env.OPENWORK_RUNTIME_DB?.trim()) throw new Error('Unset OPENWORK_RUNTIME_DB to isolate the local Computer sandboxes.')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const base = await realpath(root)
  if (base === '/') throw new Error('The host root cannot be used by the local Computer bridge.')
  const bearer = Buffer.from(digest(`Bearer ${token}`), 'hex')
  const source = { id: 'local-cloud-chat', provider: 'other', kind: 'cloud_sandbox', ownerMemberId: owner, label: 'Cloud chat', availability: 'online' }
  const sourceRef = { kind: 'computer', id: source.id }
  const stopping = new AbortController()
  const machines = new Map()
  for (const [id, label] of [['laptop', 'Laptop'], ['studio', 'Studio']]) {
    const deviceRoot = await ownDirectory(join(base, label))
    const folder = await ownDirectory(join(deviceRoot, 'shared'))
    const runtime = await ownDirectory(join(deviceRoot, 'runtime'))
    const device = { id, provider: 'openwork_desktop', kind: 'member_machine', ownerMemberId: owner, label, availability: 'online' }
    const scope = { surface: 'sandbox', folders: [folder], writableFolders: [folder] }
    const machine = { device, folder, scope, allowed: true, admission: new AbortController() }
    if (process.env.OPENWORK_RUNTIME_DB?.trim()) throw new Error('Unset OPENWORK_RUNTIME_DB to isolate the local Computer sandboxes.')
    machine.guest = createSandbox({ configPath: join(runtime, 'server.json') }, {
      async admit() {
        return !stopping.signal.aborted && !process.env.OPENWORK_RUNTIME_DB?.trim()
          && machine.allowed && device.availability === 'online' && await authorize()
      },
    })
    machines.set(id, machine)
  }

  const state = await ownDirectory(join(base, 'computer-bridge-state'))
  const dbPath = join(state, 'receipts.sqlite')
  const previousDb = await lstat(dbPath).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (previousDb && (!previousDb.isFile() || previousDb.nlink !== 1)) throw new Error('Invalid local Computer receipt store.')
  const db = new DatabaseSync(dbPath, { timeout: 5000 })
  db.exec('PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS calls (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt TEXT)')
  const lookup = db.prepare('SELECT fingerprint, receipt FROM calls WHERE key = ?')
  const reserve = db.prepare('INSERT INTO calls (key, fingerprint) VALUES (?, ?) ON CONFLICT DO NOTHING')
  const save = db.prepare('UPDATE calls SET receipt = ? WHERE key = ?')
  const active = new Map()
  const devices = [...machines.values()].map(machine => machine.device)

  function policyFor(device) {
    const machine = machines.get(device.id)
    return {
      organization: { allowed: true, requireSandboxOnPersonal: true },
      owner: { choice: 'allow' },
      grants: machine.allowed ? [{ source: sourceRef, targetId: device.id, scope: machine.scope }] : [],
    }
  }

  async function run(machine, assignment, signal) {
    try {
      await verifyImage()
    } catch {
      return { state: 'failed', error: { code: 'sandbox_unavailable', message: 'The pinned local sandbox image is unavailable. Nothing ran.' } }
    }
    const { folder, guest } = machine
    if (await usesLinkedPath(folder, assignment.call.input[assignment.call.tool === 'shell' ? 'cwd' : 'path'])) {
      return { state: 'failed', error: { code: 'linked_path', message: 'Choose a path that does not use symbolic links or linked files. Nothing ran.' } }
    }
    const receipt = await runIncomingAssignment(assignment, {
      enabled: machine.allowed && machine.device.availability === 'online',
      sources: [sourceRef], folders: [{ path: folder, access: 'edit' }],
    }, guest, signal)
    switch (receipt.status) {
      case 'done': return { state: 'done', output: receipt.output, truncated: receipt.truncated, exitCode: receipt.exitCode }
      case 'failed': return { state: 'failed', error: receipt.error }
      case 'refused': return { state: 'refused', ...refusal(receipt.code, machine.device) }
    }
  }

  async function execute(command, machine, call) {
    const signal = AbortSignal.any([stopping.signal, machine.admission.signal])
    const action = computerActionForToolCall(call)
    const computers = createComputers({ self: source, computers: devices, policyFor, run: assignment => run(machine, {
      ...assignment, id: command.callId, call, expiresAt: new Date(Date.now() + 120_000).toISOString(),
    }, signal) })
    const decision = computers.decide(source, machine.device, action)
    if (decision.outcome === 'refuse') return failure(403, decision.code, decision.message)
    if (machine.device.availability !== 'online') return failure(409, 'offline', `${machine.device.label} is offline. Nothing ran.`)

    const key = digest(JSON.stringify([owner, command.sessionId, command.callId]))
    const fingerprint = digest(JSON.stringify([command.computerId, command.revision, command.call]))
    if (!reserve.run(key, fingerprint).changes) {
      const record = lookup.get(key)
      if (record.fingerprint !== fingerprint) return failure(409, 'call_conflict', 'This tool call ID is already in use.')
      if (record.receipt) return JSON.parse(record.receipt)
      return active.get(key) ?? unknownOutcome()
    }
    const work = (async () => {
      try {
        const result = await computers.execute(machine.device, action)
        let reply
        switch (result.state) {
          case 'done': {
            const output = ['shell', 'glob', 'grep'].includes(call.tool) ? result.output.replaceAll(machine.folder, shared) : result.output
            const exitCode = call.tool === 'shell' ? result.exitCode : undefined
            reply = success({
              output: exitCode === undefined || exitCode === 0 ? output : `Exited with code ${exitCode}.\n${output}`,
              truncated: result.truncated,
              ...(exitCode === undefined ? {} : { exitCode }),
            })
            break
          }
          case 'failed': reply = failure(result.error.code === 'sandbox_unavailable' ? 503 : 409, result.error.code, result.error.message); break
          case 'refused': reply = failure(403, result.code, result.message); break
          case 'offline': reply = failure(409, 'offline', result.message); break
          default: return unknownOutcome()
        }
        save.run(JSON.stringify(reply), key)
        return signal.aborted ? unknownOutcome() : reply
      } catch {
        return unknownOutcome()
      } finally {
        active.delete(key)
      }
    })()
    active.set(key, work)
    return work
  }

  async function route(request) {
    if (request.headers['x-openwork-chat-owner'] !== owner || typeof request.headers.authorization !== 'string'
      || !timingSafeEqual(Buffer.from(digest(request.headers.authorization), 'hex'), bearer)) {
      return failure(401, 'unauthorized', 'Unauthorized.')
    }
    if (stopping.signal.aborted) return failure(503, 'unavailable', 'The Computer bridge is shutting down.')
    if (!await authorize()) return failure(403, 'source_not_allowed', 'Computer access for this Cloud chat is disabled.')
    if (request.method === 'GET' && request.url === '/computers') {
      return success({ computers: [...machines.values()].filter(machine => machine.allowed).map(({ device }) => ({
        id: device.id, label: device.label, online: device.availability === 'online', folder: shared,
      })) })
    }
    if (request.method !== 'POST' || request.url !== '/execute') return failure(404, 'not_found', 'Not found.')
    const command = await readCommand(request)
    if (!command) return failure(400, 'invalid_call', 'Invalid Computer tool call.')
    if (stopping.signal.aborted) return failure(503, 'unavailable', 'The Computer bridge is shutting down.')
    const machine = machines.get(command.computerId)
    if (!machine) return failure(404, 'computer_not_found', 'The selected computer is not available.')
    const call = translatedCall(machine.folder, command.call)
    if (!call) return failure(403, 'folder_not_shared', 'Choose a path inside /shared on the selected computer.')
    return execute(command, machine, call)
  }

  const server = createServer(async (request, response) => {
    const result = await route(request).catch(() => failure(503, 'unavailable', 'The Computer bridge could not complete the request.'))
    if (!response.destroyed) response.writeHead(result.status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(JSON.stringify(result.body))
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
    })
  } catch (error) {
    db.close()
    throw error
  }

  function update(id, change) {
    const machine = machines.get(id)
    if (!machine || stopping.signal.aborted) return false
    change(machine)
    if (!machine.allowed || machine.device.availability !== 'online') machine.admission.abort()
    else if (machine.admission.signal.aborted) machine.admission = new AbortController()
    return true
  }

  let closed
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    setOnline(id, online) {
      if (typeof online !== 'boolean') throw new TypeError('Online must be a boolean.')
      return update(id, machine => { machine.device.availability = online ? 'online' : 'offline' })
    },
    setAllowed(id, allowed) {
      if (typeof allowed !== 'boolean') throw new TypeError('Allowed must be a boolean.')
      return update(id, machine => { machine.allowed = allowed })
    },
    close() {
      return closed ??= (async () => {
        stopping.abort()
        const drained = new Promise(resolve => server.close(resolve))
        server.closeAllConnections()
        const settled = await Promise.allSettled([...machines.values()].map(machine => machine.guest.close()))
        await Promise.allSettled(active.values())
        await drained
        db.close()
        const failed = settled.find(item => item.status === 'rejected')
        if (failed) throw failed.reason
      })()
    },
  }
}
