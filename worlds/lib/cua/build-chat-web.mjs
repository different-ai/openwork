import { mkdir } from 'node:fs/promises'
import { buildLocalCloudWeb } from '../../../ee/apps/headless-runner/cloud-chats/web-host.mjs'

if (process.cwd() !== '/workspace' || process.getuid() === 0 || process.platform !== 'linux') throw new Error('Expected the Cua Linux guest')
const root = '/run/world/chat-parity'
await mkdir(root, { recursive: true, mode: 0o700 })
await buildLocalCloudWeb({ root, webOrigin: 'http://127.0.0.1:45670' })
