import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export async function openLocalState(root, modelId) {
  const file = join(root, 'profile.json')
  const lock = new DatabaseSync(join(root, 'launcher-lock.sqlite'))
  try {
    lock.exec('BEGIN EXCLUSIVE')
    const data = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    let saved
    if (data) {
      try {
        const info = await data.stat()
        if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size > 4096) throw new Error('Local Cloud profile must be a private file.')
        saved = JSON.parse(await data.readFile('utf8'))
        if (!/^den_local_chat_[a-f0-9]{32}$/.test(saved.name) || !saved.userId || !saved.orgId || !saved.email?.endsWith('@example.test') || !saved.password || !saved.auth || !saved.encryption) throw new Error('Incomplete local profile. Refusing to start with a blank chat directory.')
        if (saved.webPort !== null && (!Number.isInteger(saved.webPort) || saved.webPort < 1024 || saved.webPort > 65535)) throw new Error('Invalid local web port')
        if (saved.modelId !== modelId) throw new Error('Use the same model as the original local profile or start in an empty directory.')
      } finally { await data.close() }
    } else if ((await readdir(root)).some(name => !name.startsWith('launcher-lock.sqlite'))) {
      throw new Error('Use a new private directory or an existing Local Cloud profile. No existing data was changed.')
    }
    const name = saved?.name ?? `den_local_chat_${randomBytes(16).toString('hex')}`
    return {
      database: { name, resume: Boolean(saved) }, saved,
      async save(settings) {
        const temp = `${file}.${randomBytes(8).toString('hex')}`
        await writeFile(temp, JSON.stringify({ ...settings, name, modelId }), { flag: 'wx', mode: 0o600 })
        await rename(temp, file)
      },
      close: () => lock.close(),
    }
  } catch (error) {
    lock.close()
    if (error.errcode === 5) throw new Error('This Local Cloud profile is already running.')
    throw error
  }
}
