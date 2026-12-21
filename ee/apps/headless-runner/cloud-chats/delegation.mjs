const sessionPattern = /^ses_[a-zA-Z0-9]{1,236}$/
const readOnlyTools = new Set(["read", "glob", "grep", "cloud_connector_search", "cloud_connector_read", "cloud_skill_list", "cloud_skill_get"])
const buildTools = new Set([...readOnlyTools, "write", "edit", "shell"])
const terminalEvents = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]

function bounded(value, fallback, max) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw new Error("Invalid Cloud delegation limit.")
  return parsed
}

export const delegationOutput = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    status: { enum: ["running", "refused"] },
    output: { type: "string" },
  },
  required: ["status", "output"],
  additionalProperties: false,
}

export function isNativeDelegationTool(tool) {
  return tool.id === "subagent" && tool.name === "subagent"
}

export function createDelegation(bindings, { maxDepth, maxConcurrent, storage } = {}) {
  const depthLimit = bounded(maxDepth, 1, 8)
  const concurrentLimit = bounded(maxConcurrent, 4, 16)
  const roots = new Map()
  const children = new Map()
  const notifications = new Map()
  const stoppedRoots = new Set()
  const stopKey = id => `cloud-chat:delegation:stopped:${id}`
  let session
  let readSession

  async function attachHost(host) {
    readSession = (sessionID, signal) => host.sessions.get({ sessionID }, { signal })
    const response = await host.fetch(new Request("https://chat.invalid/api/experimental/job?kind=subagent&status=running"))
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error("Could not recover delegated tasks.")
    }
    const { data } = await response.json()
    if (!Array.isArray(data)) throw new Error("Invalid delegated task state.")
    await Promise.all(data.map(async job => {
      const sessionID = job?.childSessionID
      if (job?.kind !== "subagent" || !sessionPattern.test(sessionID ?? "")) return
      if (children.has(sessionID)) return
      await host.sessions.interrupt({ sessionID })
      await host.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(10_000) })
    }))
  }

  async function rootStopped(id) {
    return stoppedRoots.has(id) || (await storage?.get(stopKey(id))) === true
  }

  async function acceptPrompt({ sessionID }) {
    if (!await rootStopped(sessionID)) return
    await storage?.delete(stopKey(sessionID))
    stoppedRoots.delete(sessionID)
  }

  async function lineage(sessionID, signal) {
    const seen = new Set()
    let current = sessionID
    while (sessionPattern.test(current ?? "") && !seen.has(current) && seen.size <= 8) {
      seen.add(current)
      const info = readSession ? await readSession(current, signal) : await session.get({ sessionID: current }, { signal })
      if (info?.id !== current) break
      if (info.parentID == null) return { rootID: current, depth: seen.size - 1 }
      current = info.parentID
    }
    throw new Error("Could not find the chat that started this task.")
  }

  async function rootOf(sessionID, signal) {
    return (await lineage(sessionID, signal)).rootID
  }

  async function inheritedContext(sessionID, { agent, signal } = {}) {
    const { rootID, depth } = await lineage(sessionID, signal)
    const child = children.get(sessionID)
    if (await rootStopped(rootID) || (depth && (!child || child.rootID !== rootID || child.stopped || child.terminal))) {
      throw new Error("This delegated task was stopped. Start a new task to continue.")
    }
    const readOnly = agent === "plan" || child?.readOnly === true
    return { rootID, depth, readOnly, rootAgent: readOnly ? "plan" : "build" }
  }

  const result = text => ({ output: { status: "refused", output: text }, content: [{ type: "text", text }] })

  function release(task) {
    const running = roots.get(task.rootID)
    running?.delete(task)
    if (running?.size === 0) roots.delete(task.rootID)
    if (children.get(task.id) === task) children.delete(task.id)
    if (notifications.get(task.notificationID) === task) notifications.delete(task.notificationID)
  }

  function wrap(execute) {
    return async (input, context) => {
      const { sessionID, agent, signal } = context
      const { rootID, depth, readOnly } = await inheritedContext(sessionID, { agent, signal })
      if (depth >= depthLimit) return result("This task cannot delegate any further. Complete it in this chat.")
      if (input.sessionID || input.model) return result("Start a new delegated task using the current model.")
      if (input.agent !== "general") return result("Use the general agent for delegated tasks in this chat.")
      const running = roots.get(rootID) ?? new Set()
      if ([...running].filter(task => !task.terminal).length >= concurrentLimit) {
        return result(`This chat can run ${concurrentLimit} delegated tasks at once. Wait for those tasks to finish.`)
      }
      signal.throwIfAborted()
      const task = { rootID, parentID: sessionID, readOnly, stopped: false, id: undefined }
      roots.set(rootID, running)
      running.add(task)
      const progress = async update => {
        signal.throwIfAborted()
        if (task.stopped) throw new Error("This delegated task was stopped.")
        if (!sessionPattern.test(update.sessionID ?? "")) throw new Error("Could not start the delegated task.")
        task.id = update.sessionID
        children.set(task.id, task)
        await context.progress(update)
      }
      try {
        const output = await execute({ agent: input.agent, description: input.description, prompt: input.prompt }, { ...context, progress })
        if (!task.id) release(task)
        if (task.stopped && task.id) await session.interrupt({ sessionID: task.id })
        return output
      } catch (cause) {
        if (task.id) await session.interrupt({ sessionID: task.id }).catch(() => {})
        release(task)
        throw cause
      }
    }
  }

  function connect(ctx) {
    session = ctx.session
    const controller = new AbortController()
    const stream = ctx.event.subscribe({
      types: ["session.execution.started", "session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled", ...terminalEvents],
      signal: controller.signal,
    })
    async function listen() {
      for await (const event of stream) {
        const { sessionID, inboxID, item } = event.data ?? {}
        if (event.type === "session.inbox.enqueued") {
          const metadata = item?.type === "synthetic" ? item.payload?.metadata : undefined
          const task = metadata?.source === "subagent" ? children.get(metadata.childID) : undefined
          if (task?.parentID === sessionID) {
            task.notificationID = inboxID
            notifications.set(inboxID, task)
          }
          continue
        }
        if (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled") {
          const task = notifications.get(inboxID)
          if (task?.parentID === sessionID) {
            task.reported = true
            if (task.terminal) release(task)
          }
          continue
        }
        const task = children.get(sessionID)
        if (event.type === "session.execution.started") {
          if (task?.stopped) void session.interrupt({ sessionID }).catch(() => {})
          if (!task && sessionPattern.test(sessionID ?? "")) {
            void session.get({ sessionID }).then(info => {
              if (info.parentID && !children.has(sessionID)) return session.interrupt({ sessionID })
            }).catch(() => {})
          }
        } else if (task) {
          task.terminal = true
          if (task.reported) release(task)
        }
      }
    }
    void listen().catch(() => {})
    return () => controller.abort()
  }

  async function checkModel({ sessionID, agent, kind }) {
    if (kind !== "primary") return
    try {
      await inheritedContext(sessionID, { agent })
    } catch (cause) {
      await session.interrupt({ sessionID }).catch(() => {})
      throw cause
    }
  }

  async function checkTool({ sessionID, agent, tool }) {
    const context = await inheritedContext(sessionID, { agent })
    if (!context.depth || tool === "subagent") return
    if (!(context.readOnly ? readOnlyTools : buildTools).has(tool)) {
      throw new Error(context.readOnly ? "The parent is in Plan mode, so this task is read-only." : "This tool is not available to delegated tasks.")
    }
  }

  function running(rootID) {
    return roots.get(rootID)?.size > 0
  }

  async function stop(sessionID) {
    const child = children.get(sessionID)
    const tasks = [...(roots.get(child?.rootID ?? sessionID) ?? [])].filter(task => {
      if (!child) return true
      for (let item = task; item; item = children.get(item.parentID)) {
        if (item === child) return true
      }
      return false
    })
    for (const task of tasks) task.stopped = true
    if (!child && tasks.length) {
      stoppedRoots.add(sessionID)
      await storage?.put(stopKey(sessionID), true)
    }
    return tasks.map(task => task.id).filter(Boolean)
  }

  async function contextFor(sessionID, options) {
    const inherited = await inheritedContext(sessionID, options)
    const [binding, approval] = await Promise.all([bindings.get(inherited.rootID), bindings.approval(inherited.rootID)])
    return { ...inherited, binding, approval }
  }

  return { attachHost, connect, acceptPrompt, rootOf, inheritedContext: contextFor, executionContext: inheritedContext,
    wrap, checkModel, checkTool, running, stop, depthLimit }
}

export function rootPermission(permission, rootID) {
  if (permission.sessionID === rootID) return permission
  return { ...permission, sessionID: rootID, metadata: { ...permission.metadata, openworkChildSessionID: permission.sessionID } }
}
