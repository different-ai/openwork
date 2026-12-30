import { clearPrefix } from "./clear-prefix.mjs"
import { callbackHeaders } from "./den-callback.mjs"

const emptyBinding = Object.freeze({ computerId: null, revision: null, label: null, folder: null })
const bindingKey = sessionId => `cloud-chat:binding:${sessionId}`
const approvalKey = sessionId => `cloud-chat:approval:${sessionId}`
const approvals = ["auto", "ask"]
const receiptKey = (sessionId, callId) => `cloud-chat:receipt:${JSON.stringify([sessionId, callId])}`
const isId = value => typeof value === "string" && value.trim().length > 0 && value.length <= 512
const isRevision = value => value === null || isId(value)
const managedId = "managed"
const isSandbox = id => /^sandbox_[a-f0-9]{64}(?:_rdv_[0-9a-z]{26}|_ext)?$/.test(id)
const isRegistered = id => id.startsWith("rdv_") || id === managedId || isSandbox(id)
const denPath = "/v1/internal/cloud-chats"

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) })
}

function bridgeURL(value) {
  try {
    const url = new URL(value)
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)
      && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url
  } catch {}
  throw fail(503, "The local Computer service is not configured.")
}

function unknownOutcome() {
  return fail(409, "The Computer did not confirm this call. It may have run and will not be sent again.", "computer_outcome_unknown")
}

function executionResult(result) {
  if (typeof result?.output !== "string" || (result.truncated !== undefined && typeof result.truncated !== "boolean")
    || (result.exitCode !== undefined && !Number.isSafeInteger(result.exitCode))) throw unknownOutcome()
  return {
    output: result.output,
    truncated: result.truncated === true,
    ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
  }
}

async function fingerprint(computerId, revision, call) {
  const text = JSON.stringify([computerId, revision, call], (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value)
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function createBindingStore(ctx, env, owner) {
  const { storage } = ctx
  const running = new Map()
  const changingApproval = new Set()
  const changing = new Set()
  const adopting = new Map()

  async function request(registered, path, { body, signal } = {}) {
    const token = env.OPENWORK_CHAT_COMPUTER_TOKEN
    const headers = registered ? callbackHeaders(env, owner) : isId(token) && isId(owner)
      ? { authorization: `Bearer ${token}`, "x-openwork-chat-owner": owner } : null
    const address = registered ? env.OPENWORK_CHAT_DEN_URL : env.OPENWORK_CHAT_COMPUTER_URL
    if (!headers) throw fail(503, "The Computer service is not configured.")
    const url = new URL(registered ? `${denPath}${path}` : path, bridgeURL(address))
    let response, result
    try {
      response = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...headers,
          ...(registered && path === "/computers" ? { "x-openwork-chat-sandboxes": "1", "x-openwork-chat-machines": "1" } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body,
        signal,
        redirect: "manual",
      })
      result = await response.json()
    } catch {
      if (body !== undefined) throw unknownOutcome()
      if (signal?.aborted) throw fail(409, "The Computer call was canceled.")
      throw fail(503, "The local Computer service is unavailable.")
    }
    if (response.status !== 200) {
      const code = typeof result?.code === "string" ? result.code : typeof result?.error === "string" ? result.error : undefined
      if (body !== undefined && (code === "outcome_unknown" || code === "computer_outcome_unknown"
        || (registered && response.status >= 500))) throw unknownOutcome()
      if (response.status < 400 || response.status > 599 || typeof result?.message !== "string") {
        if (body !== undefined) throw unknownOutcome()
        throw fail(502, "The local Computer service returned an invalid response.")
      }
      throw fail(response.status, result.message, code)
    }
    return result
  }

  async function directory(registered, signal) {
    const result = await request(registered, "/computers", { signal })
    const ids = new Set()
    const invalid = () => fail(502, "The Computer directory is invalid.")
    if (!Array.isArray(result?.computers)) throw invalid()
    return result.computers.map(computer => {
      if (!isId(computer?.id) || typeof computer.label !== "string" || typeof computer.online !== "boolean"
        || typeof computer.folder !== "string" || ids.has(computer.id) || isRegistered(computer.id) !== registered
        || (registered && !(computer.id === managedId || isSandbox(computer.id)
          ? computer.kind === "cloud_sandbox" && computer.folder === "/shared"
          : computer.kind === "member_machine" && /^\/shared\/[a-f0-9]{64}$/.test(computer.folder)))) throw invalid()
      const { id, label, online, folder, kind } = computer
      ids.add(id)
      return registered ? { id, label, online, folder, kind,
        ...(isSandbox(id) && computer.startsWhenNeeded === true ? { startsWhenNeeded: true } : {}) } : { id, label, online, folder }
    })
  }

  async function list() {
    const local = env.OPENWORK_CHAT_COMPUTER_URL !== undefined || env.OPENWORK_CHAT_COMPUTER_TOKEN !== undefined
    const registered = env.OPENWORK_CHAT_DEN_URL !== undefined || env.OPENWORK_CHAT_DEN_TOKEN !== undefined
    if (!local && !registered) throw fail(503, "The Computer service is not configured.")
    const [sandboxes, machines] = await Promise.all([local ? directory(false) : [], registered ? directory(true) : []])
    return { computers: [...sandboxes, ...machines] }
  }

  async function availableComputer(id, signal) {
    const computers = await directory(isRegistered(id), signal)
    const computer = computers.find(candidate => candidate.id === id)
    if (!computer) throw fail(403, "The selected Computer is not authorized.", "computer_not_allowed")
    if (!computer.online) throw fail(409, "The selected Computer is offline.", "computer_offline")
    return computer
  }

  async function get(sessionId) {
    if (!isId(sessionId)) throw fail(400, "A valid chat ID is required.")
    return (await storage.get(bindingKey(sessionId))) ?? { ...emptyBinding }
  }

  function assertRevision(binding, revision) {
    if (binding.revision !== revision) {
      throw fail(409, "The Computer selection changed. Refresh and try again.", "binding_changed")
    }
  }

  function assertIdle(sessionId) {
    if (running.has(sessionId) || changing.has(sessionId)) {
      throw fail(409, "A Computer call or selection change is in progress.", "computer_busy")
    }
  }

  async function set(sessionId, selection) {
    if (!selection || !isRevision(selection.revision) || !(selection.computerId === null || isId(selection.computerId))) {
      throw fail(400, "A Computer ID and the current binding revision are required.")
    }
    const { computerId, revision } = selection
    assertIdle(sessionId)
    assertRevision(await get(sessionId), revision)
    const computer = computerId === null ? null : await availableComputer(computerId)
    assertIdle(sessionId)
    changing.add(sessionId)
    try {
      const next = { computerId, revision: crypto.randomUUID(), label: computer?.label ?? null, folder: computer?.folder ?? null }
      return await storage.transaction(async tx => {
        const key = bindingKey(sessionId)
        assertRevision((await tx.get(key)) ?? emptyBinding, revision)
        await tx.put(key, next)
        return next
      })
    } finally {
      changing.delete(sessionId)
    }
  }

  async function adopt(sessionId, signal) {
    if (env.OPENWORK_CHAT_DEN_URL === undefined && env.OPENWORK_CHAT_DEN_TOKEN === undefined) return null
    const computer = (await directory(true, signal)).find(candidate => candidate.id === managedId && candidate.online)
    if (!computer) return null
    if (changing.has(sessionId)) throw fail(409, "The Computer selection is changing.", "binding_changed")
    changing.add(sessionId)
    try {
      const next = { computerId: managedId, revision: crypto.randomUUID(), label: computer.label, folder: computer.folder, automatic: true }
      return await storage.transaction(async tx => {
        const key = bindingKey(sessionId)
        if (await tx.get(key)) return null
        await tx.put(key, next)
        return next
      })
    } finally {
      changing.delete(sessionId)
    }
  }

  async function target(sessionId, signal) {
    const binding = await get(sessionId)
    if (binding.revision !== null) return { binding, adopted: false }
    let pending = adopting.get(sessionId)
    if (!pending) {
      pending = adopt(sessionId, signal).finally(() => adopting.delete(sessionId))
      adopting.set(sessionId, pending)
      const adopted = await pending
      if (adopted) return { binding: adopted, adopted: true }
    } else {
      await pending
    }
    return { binding: await get(sessionId), adopted: false }
  }

  async function withApprovalDispatch(sessionId, dispatch) {
    if (changingApproval.has(sessionId)) {
      throw fail(409, "The chat's approval mode is changing. Request the tool again.", "cloud_run_busy")
    }
    running.set(sessionId, (running.get(sessionId) ?? 0) + 1)
    try {
      return await dispatch()
    } finally {
      const remaining = running.get(sessionId) - 1
      if (remaining === 0) running.delete(sessionId)
      else running.set(sessionId, remaining)
    }
  }

  async function execute(sessionId, revision, call, signal, callId, keep) {
    if (!isId(sessionId) || !isRevision(revision) || !isId(callId) || !call || typeof call !== "object") {
      throw fail(400, "A valid chat ID, binding revision, and Computer call ID are required.")
    }
    if (changing.has(sessionId)) throw fail(409, "The Computer selection is changing.", "binding_changed")
    return withApprovalDispatch(sessionId, async () => {
      const binding = await get(sessionId)
      assertRevision(binding, revision)
      if (binding.computerId === null) throw fail(409, "No Computer selected.", "computer_not_selected")
      if (signal?.aborted) throw fail(409, "The Computer call was canceled.")
      const registered = isRegistered(binding.computerId)
      const computer = await availableComputer(binding.computerId, signal)
      if (computer.folder !== binding.folder) {
        throw fail(409, "The shared folder changed. Select the Computer again.", "binding_changed")
      }
      const hash = await fingerprint(binding.computerId, revision, call)
      const key = receiptKey(sessionId, callId)
      const receipt = keep && await storage.transaction(async tx => {
        const existing = await tx.get(key)
        if (existing) return existing
        if (signal?.aborted) throw fail(409, "The Computer call was canceled.")
        await tx.put(key, { hash, state: "pending" })
        return null
      })
      if (receipt) {
        if (receipt.hash !== hash) throw fail(409, "This Computer call ID belongs to another request.", "computer_call_conflict")
        if (receipt.state === "done") return executionResult(receipt)
        if (receipt.state === "failed") throw fail(receipt.status, receipt.message, receipt.code)
        throw unknownOutcome()
      }
      let result
      try {
        if (signal?.aborted) throw fail(409, "The Computer call was canceled.")
        result = await request(registered, "/execute", {
          body: JSON.stringify({
            sessionId, computerId: binding.computerId, revision, call, callId,
            ...(registered ? { folder: binding.folder } : {}),
          }), signal,
        })
      } catch (error) {
        if (keep && error.code !== "computer_outcome_unknown") {
          await storage.put(key, { hash, state: "failed", status: error.status, message: error.message, code: error.code })
        }
        throw error
      }
      const completed = executionResult(result)
      if (keep) await storage.put(key, { hash, state: "done", ...completed })
      return completed
    })
  }

  async function approval(sessionId) {
    if (!isId(sessionId)) throw fail(400, "A valid chat ID is required.")
    const saved = await storage.get(approvalKey(sessionId))
    return saved === undefined || saved === "auto" ? "auto" : "ask"
  }

  async function setApproval(sessionId, mode) {
    if (!isId(sessionId) || !approvals.includes(mode)) throw fail(400, "Choose Auto or Ask before actions.")
    if (running.has(sessionId) || changingApproval.has(sessionId)) {
      throw fail(409, "Wait for the current turn to finish before changing approval mode.", "cloud_run_busy")
    }
    changingApproval.add(sessionId)
    try {
      await storage.put(approvalKey(sessionId), mode)
      return mode
    } finally {
      changingApproval.delete(sessionId)
    }
  }

  const runResult = (sessionId, revision, call, signal, callId) => execute(sessionId, revision, call, signal, callId, true)
  const run = async (...args) => (await runResult(...args)).output
  const look = async (sessionId, revision, call, signal) => {
    const { output, truncated } = await execute(sessionId, revision, call, signal, `look-${crypto.randomUUID()}`, false)
    return { output, truncated }
  }

  async function remove(sessionId) {
    await storage.delete([bindingKey(sessionId), approvalKey(sessionId)])
    await clearPrefix(storage, `cloud-chat:receipt:[${JSON.stringify(sessionId)},`)
  }

  return { list: () => list(), get, set, target, run, runResult, look, approval, setApproval, withApprovalDispatch, assertIdle, remove }
}
