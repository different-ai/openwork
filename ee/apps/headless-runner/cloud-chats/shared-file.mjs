const maxPath = 1024
const maxBytes = 128_000
const more = "\n[More guest lines available; use offset]"
const cut = "\n[Sandbox output truncated]"

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code })
}

export function sharedPath(folder, path) {
  if (typeof folder !== "string" || !folder.startsWith("/") || typeof path !== "string" || !path.trim() || path.length > maxPath || path.includes("\0")) {
    throw fail(400, "Choose a file in the shared folder.", "file_not_shared")
  }
  const parts = []
  for (const part of (path.startsWith("/") ? path : `${folder}/${path}`).split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  const resolved = `/${parts.join("/")}`
  if (!resolved.startsWith(`${folder}/`)) throw fail(403, "That file is outside the folder shared with this chat.", "file_not_shared")
  return resolved
}

function lines(output, first) {
  const rows = output.split("\n")
  return rows.map((row, index) => {
    const prefix = `${first + index}: `
    if (!row.startsWith(prefix)) throw fail(409, "The Computer returned this file in a form that can’t be shown.", "file_unreadable")
    return row.slice(prefix.length)
  })
}

function fileRoot(binding) {
  return binding.computerId.startsWith("rdv_") ? "/shared" : binding.folder
}

export async function sharedFileTarget(bindings, sessionId, revision, path) {
  const binding = await bindings.get(sessionId)
  if (binding.computerId === null) throw fail(409, "No Computer selected.", "computer_not_selected")
  const resolved = sharedPath(fileRoot(binding), path)
  if (binding.revision !== revision) throw fail(409, "The Computer selection changed. Refresh and try again.", "binding_changed")
  return { computerId: binding.computerId, path: resolved }
}

export async function readSharedFile(bindings, sessionId, revision, path, signal) {
  const binding = await bindings.get(sessionId)
  if (binding.computerId === null) throw fail(409, "No Computer selected.", "computer_not_selected")
  const resolved = sharedPath(fileRoot(binding), path)
  const text = []
  let limit = 2000
  for (let calls = 0; calls < 60; calls++) {
    const offset = text.length + 1
    const { output, truncated } = await bindings.look(sessionId, revision, { tool: "read", input: { path: resolved, offset, limit } }, signal)
    if (truncated || output.endsWith(cut)) {
      if (limit === 1) break
      limit = Math.max(1, Math.floor(limit / 4))
      continue
    }
    const partial = output.endsWith(more)
    text.push(...lines(partial ? output.slice(0, -more.length) : output, offset))
    const content = text.join("\n")
    if (new TextEncoder().encode(content).length > maxBytes) break
    if (!partial) return { path: resolved, content }
  }
  throw fail(409, "This file is too large to show here.", "file_too_large")
}
