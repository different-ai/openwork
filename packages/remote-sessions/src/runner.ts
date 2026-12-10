import type {
  AttachCommand, CommandEntry, Complete, HarnessAdapter, Journal, JournalStore, Progress, RequestComplete,
  Receipt, RequestEntry, SessionAccess, SessionError, SessionRunner, Transport,
} from "./types.ts"
import { DEFAULT_OPERATION_TIMEOUT_MS, MAX_COMMAND_ENTRIES, MAX_REQUEST_ENTRIES, SessionRunnerError } from "./types.ts"
import { integer, parseCommand, parseError, parseJournal, parseProgress, parseReadResult, parseReceipt,
  parseRequest, parseRequestComplete, parseSendResult, parseStopResult, stableMessageId, sessionIdForCommand } from "./protocol.ts"
import { bounded, throwIfAborted } from "./timeout.ts"
import { parseProgressReportRejection } from "./remote-client.ts"

export interface SessionRunnerOptions {
  adapter: HarnessAdapter
  store: JournalStore
  transport: Transport
  now?: () => number
  operationTimeoutMs?: number
  sessionAccess?: () => SessionAccess
  canReportProgress?: (commandId: string) => boolean
  onProgressReportError?: (commandId: string, error: unknown) => void
}
function failure(code: string, message: string): SessionError { return { code, message } }
function ambiguousSend(receipt: Receipt): SessionError {
  return failure("ambiguous_send", `Native send may have been accepted in session ${receipt.sessionId}, workspace ${receipt.workspaceId}. Inspect that local session; this send will never be retried automatically.`)
}
function definitive(error: unknown): SessionError | null {
  if (!(error instanceof SessionRunnerError) || error.code === "operation_timeout" || error.code === "invalid_data") return null
  return parseError({ code: error.code, message: error.message })
}
function ambiguousAnswer(): SessionError {
  return failure("ambiguous_answer", "The answer may already have reached the session. Check it on that computer before answering again; it will not be sent again automatically.")
}
function unknownReceipt(): SessionError {
  return failure("unknown_receipt", "Only a session delivered by this account's local journal can be controlled.")
}
function accessRevoked(): SessionError {
  return failure("session_access_denied", "This computer no longer allows sessions that were started on it.")
}
function tasksOff(): SessionError {
  return failure("remote_access_off", "This computer doesn't take tasks from other devices.")
}
function staleRequest(error: unknown): boolean { return error instanceof SessionRunnerError && error.code === "stale_request" }
function same(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b) }
function sameProgress(a: Progress | null, b: Progress): boolean {
  if (!a) return false
  const { observedAt: _a, ...left } = a
  const { observedAt: _b, ...right } = b
  return same(left, right)
}

export function createSessionRunner(options: SessionRunnerOptions): SessionRunner {
  const { adapter, store, transport } = options
  const clock = options.now ?? Date.now
  const now = () => integer(clock())
  const timeoutMs = integer(options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS, 1, 120_000)
  const sessionAccess = options.sessionAccess ?? (() => "created")
  const revoked = (entry: CommandEntry) => entry.command.kind === "remote_session_attach" && sessionAccess() !== "all"
  const closed = (entry: CommandEntry | undefined): SessionError | null => {
    const access = sessionAccess()
    if (access === "off") return failure("remote_access_off", "This computer no longer takes anything from other devices.")
    if (entry?.command.kind === "remote_session_attach" && access !== "all") return accessRevoked()
    return entry?.reportRetirement ? failure("command_session_retired", "This remote session is no longer connected.") : null
  }
  const creation = adapter.creation ?? "at_most_once"
  if (creation !== "idempotent" && creation !== "at_most_once") throw new SessionRunnerError("invalid_data", "Invalid adapter creation capability.")
  const canReplayCreation = (entry: CommandEntry) => entry.command.kind === "remote_session_attach"
    || (entry.creation === "idempotent" && creation === "idempotent")
  const sendReplay = adapter.sendReplay ?? "idempotent"
  if (sendReplay !== "idempotent" && sendReplay !== "at_most_once") throw new SessionRunnerError("invalid_data", "Invalid adapter send replay capability.")
  const canReplaySend = (entry: CommandEntry | RequestEntry) => entry.sendReplay === "idempotent" && sendReplay === "idempotent"
  let journal: Journal | undefined
  let poisoned = false
  let queue: Promise<void> = Promise.resolve()
  // Tail-only refreshes avoid a journal write. Keep their high-water mark in
  // memory while connected; Den returns the floor if a restart races it.
  const refreshedAt = new Map<string, number>()

  function state(): Journal {
    if (!journal || poisoned) throw new SessionRunnerError("journal_unavailable", "Reload the runner from a valid durable journal before continuing.")
    return journal
  }
  async function persist(next: Journal): Promise<void> {
    const validated = parseJournal(next)
    try { await store.save(structuredClone(validated)) }
    catch (error) { poisoned = true; throw error }
    journal = validated
    if (refreshedAt.size) {
      const liveIds = new Set(journal.commands.filter(e => !e.reportRetirement).map(e => e.command.commandId))
      for (const id of refreshedAt.keys()) if (!liveIds.has(id)) refreshedAt.delete(id)
    }
  }
  async function load(): Promise<void> {
    if (poisoned) state()
    if (journal) return
    try { journal = parseJournal(await store.load()) }
    catch (error) { poisoned = true; throw error }
    if (journal.commands.some(e => e.phase === "prepared" && !canReplayCreation(e))) {
      await persist({ ...journal, commands: journal.commands.map(e => e.phase !== "prepared" || canReplayCreation(e) ? e : {
        ...e, phase: "failed", completion: { status: "failed", error: failure("ambiguous_creation",
          "Creation was interrupted before a receipt was saved. Inspect the native harness; this command will not create another session.") },
      }) })
    }
    await recoverUnsafeSends()
  }
  async function recoverUnsafeSends(): Promise<void> {
    const current = state()
    let changed = false
    let commands = current.commands.map(e => {
      if (e.phase !== "created" || !e.turn || !e.receipt || canReplaySend(e)) return e
      changed = true
      const completion: Complete = { status: "failed", error: ambiguousSend(e.receipt) }
      const recovered: CommandEntry = { ...e, phase: "failed", completion }
      return recovered
    })
    const requests = current.requests.map(e => {
      if (e.completion || e.request.action !== "send" || !e.turn || canReplaySend(e)) return e
      changed = true
      const completion: RequestComplete = { status: "failed", error: ambiguousSend(e.request) }
      commands = commands.map(c => c.command.commandId === e.request.commandId && c.phase === "delivered" && !c.reportRetirement && c.lastMessageId !== e.messageId
        ? { ...c, turn: e.turn, lastMessageId: e.messageId, progress: null, reportedProgress: null } : c)
      return { ...e, completion }
    })
    if (changed) await persist({ ...current, commands, requests })
  }
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const task = queue.then(async () => { await load(); return operation() })
    queue = task.then(() => {}, () => {})
    return task
  }
  function command(id: string): CommandEntry {
    const entry = state().commands.find(e => e.command.commandId === id)
    if (!entry) throw new SessionRunnerError("unknown_command", "The command is not in this account's local journal.")
    return entry
  }
  function request(id: string): RequestEntry {
    const entry = state().requests.find(e => e.request.requestId === id)
    if (!entry) throw new SessionRunnerError("unknown_request", "The request is not in this account's local journal.")
    return entry
  }
  async function saveCommand(entry: CommandEntry): Promise<void> {
    await persist({ ...state(), commands: state().commands.map(e => e.command.commandId === entry.command.commandId ? entry : e) })
  }
  async function saveRequest(entry: RequestEntry): Promise<void> {
    await persist({ ...state(), requests: state().requests.map(e => e.request.requestId === entry.request.requestId ? entry : e) })
  }
  function local<T>(signal: AbortSignal, effect: (signal: AbortSignal) => Promise<T>): Promise<T> { return bounded(signal, timeoutMs, effect) }

  async function flushCommand(id: string, signal: AbortSignal): Promise<void> {
    const e = command(id)
    if (!e.completion || e.completionAcknowledged) return
    await local(signal, s => transport.complete(id, structuredClone(e.completion!), s))
    await saveCommand({ ...command(id), completionAcknowledged: true })
  }
  async function flushRequest(id: string, signal: AbortSignal): Promise<void> {
    const e = request(id)
    if (!e.completion || e.completionAcknowledged) return
    await local(signal, s => transport.completeRequest(id, structuredClone(e.completion!), s))
    await saveRequest({ ...request(id), completionAcknowledged: true })
  }
  async function attachPrepared(value: AttachCommand, signal: AbortSignal): Promise<void> {
    const id = value.commandId
    throwIfAborted(signal)
    try {
      if (value.expiresAt <= now()) throw new SessionRunnerError("expired", "The command expired before the session could be attached.")
      const access = sessionAccess()
      if (access === "off") {
        const { code, message } = tasksOff()
        throw new SessionRunnerError(code, message)
      }
      if (access !== "all") throw new SessionRunnerError("session_access_denied", "This computer only allows sessions that were started remotely.")
      const attach = adapter.attach
      if (!attach) throw new SessionRunnerError("attach_unsupported", "This computer can't attach to a session that was started on it.")
      const creator = state().commands.find(e => e.command.kind === "remote_session_create" && e.phase !== "failed"
        && e.receipt?.sessionId === value.sessionId && e.receipt.workspaceId === value.workspaceId)
      if (creator) {
        throw new SessionRunnerError("session_already_attached", creator.phase === "delivered"
          ? "This session is already reachable through another command."
          : "Another command on this computer still holds this session.")
      }
      const receipt = parseReceipt(await local(signal, s => attach.call(adapter, structuredClone(value), s)))
      if (receipt.sessionId !== value.sessionId || receipt.workspaceId !== value.workspaceId) {
        throw new SessionRunnerError("invalid_receipt", "The computer answered for a different session than the one to attach.")
      }
      const current = state()
      const superseded = new Set(current.commands.slice(0, current.commands.findIndex(e => e.command.commandId === id))
        .filter(e => e.command.kind === "remote_session_attach" && e.command.sessionId === value.sessionId
          && e.command.workspaceId === value.workspaceId).map(e => e.command.commandId))
      await persist({ ...current,
        commands: current.commands.filter(e => !superseded.has(e.command.commandId)).map(e => e.command.commandId !== id ? e : {
          ...e, phase: "delivered", receipt, completion: { status: "delivered", sessionId: receipt.sessionId, workspaceId: receipt.workspaceId } }),
        requests: current.requests.flatMap((r): RequestEntry[] => {
          if (!superseded.has(r.request.commandId) || r.completion?.status === "failed") return [r]
          if (r.completion) return []
          const error = r.request.action === "send" && r.turn !== null ? ambiguousSend(r.request)
            : r.request.action === "answer" && r.messageId !== null ? ambiguousAnswer() : unknownReceipt()
          return [{ ...r, completion: { status: "failed", error } }]
        }),
      })
    } catch (error) {
      if (signal.aborted || poisoned) throw error
      const proven = definitive(error)
      if (!proven) throw error
      await saveCommand({ ...command(id), phase: "failed", completion: { status: "failed", error: proven } })
    }
  }
  async function createPrepared(id: string, signal: AbortSignal, firstAttempt = false): Promise<void> {
    const entry = command(id)
    if (entry.phase !== "prepared") return
    if (entry.command.kind === "remote_session_attach") return attachPrepared(entry.command, signal)
    const value = entry.command
    if (!firstAttempt && !canReplayCreation(entry)) {
      await saveCommand({ ...entry, phase: "failed", completion: { status: "failed", error: failure("ambiguous_creation",
        "Creation was interrupted before a receipt was saved. Inspect the native harness; this command will not create another session.") } })
      return
    }
    throwIfAborted(signal)
    if (entry.command.expiresAt <= now()) {
      await saveCommand({ ...entry, phase: "failed", completion: {
        status: "failed", error: failure("expired", "The command expired before creation could be attempted or safely replayed.") } })
      return
    }
    if (sessionAccess() === "off") {
      await saveCommand({ ...entry, phase: "failed", completion: { status: "failed", error: tasksOff() } })
      return
    }
    try {
      const receipt = parseReceipt(await local(signal, s => adapter.create(structuredClone(value), s)))
      if (entry.command.workspaceId && receipt.workspaceId !== entry.command.workspaceId) {
        throw new SessionRunnerError("invalid_data", "The adapter created a session in a different workspace.")
      }
      if (entry.creation === "idempotent" && receipt.sessionId !== entry.intendedSessionId) {
        throw new SessionRunnerError("invalid_data", "Idempotent creation must return the journal's deterministic session ID.")
      }
      await saveCommand({ ...command(id), phase: "created", receipt })
    } catch (error) {
      if (signal.aborted) throw error
      const proven = definitive(error)
      if (!proven) throw error
      await saveCommand({ ...command(id), phase: "failed", completion: { status: "failed", error: proven } })
    }
  }
  async function deliver(id: string, signal: AbortSignal): Promise<Complete> {
    let e = command(id)
    if (e.completion) return e.completion
    if (e.turn && e.receipt && !canReplaySend(e)) {
      const completion: Complete = { status: "failed", error: ambiguousSend(e.receipt) }
      await saveCommand({ ...e, phase: "failed", completion })
      return completion
    }
    if (e.command.expiresAt <= now()) {
      const completion: Complete = { status: "failed", error: failure("expired", "The command expired before its next native effect.") }
      await saveCommand({ ...e, phase: "failed", completion })
      return completion
    }
    if (sessionAccess() === "off") {
      const completion: Complete = { status: "failed", error: e.turn && e.receipt ? ambiguousSend(e.receipt) : tasksOff() }
      await saveCommand({ ...e, phase: "failed", completion })
      return completion
    }
    if (!e.receipt) throw new SessionRunnerError("ambiguous_creation", "A missing creation receipt cannot be replayed.")
    if (e.command.prompt !== null) {
      if (!e.turn) {
        const baseline = parseProgress(await local(signal, s => adapter.observe(structuredClone(e.receipt!), s)))
        throwIfAborted(signal)
        await saveCommand({ ...e, sendReplay: canReplaySend(e) ? "idempotent" : "at_most_once",
          turn: { messageId: e.promptMessageId!, baselineMessageCount: baseline.messageCount ?? null, seenActive: false }, lastMessageId: e.promptMessageId })
        e = command(id)
      }
      try {
        throwIfAborted(signal)
        if (e.command.expiresAt <= now() || sessionAccess() === "off") return deliver(id, signal)
        const result = parseSendResult(await local(signal, s => adapter.send(structuredClone(e.receipt!), {
          prompt: e.command.prompt!, messageId: e.promptMessageId!, model: structuredClone(e.command.model),
        }, s)))
        if (result.messageId !== null && result.messageId !== e.promptMessageId) {
          throw new SessionRunnerError("invalid_data", "The adapter returned a different stable message ID.")
        }
      } catch (error) {
        if (poisoned) throw error
        const proven = definitive(error)
        const uncertain = proven?.code === "ambiguous_send" || (!canReplaySend(e) && (signal.aborted || !proven))
        if (!uncertain && signal.aborted) throw error
        if (!uncertain && !proven) throw error
        const completion: Complete = { status: "failed", error: uncertain ? ambiguousSend(e.receipt!) : proven! }
        await saveCommand({ ...command(id), phase: "failed", completion })
        throwIfAborted(signal)
        return completion
      }
    }
    const receipt = e.receipt
    if (!receipt) throw new SessionRunnerError("invalid_data", "The delivered command has no receipt.")
    const completion: Complete = { status: "delivered", sessionId: receipt.sessionId, workspaceId: receipt.workspaceId }
    await saveCommand({ ...command(id), phase: "delivered", completion })
    return completion
  }

  function knownReceipt(e: RequestEntry): CommandEntry | undefined {
    return state().commands.find(c => c.command.commandId === e.request.commandId && c.phase === "delivered"
      && c.receipt?.sessionId === e.request.sessionId && c.receipt.workspaceId === e.request.workspaceId)
  }
  async function performRequest(id: string, signal: AbortSignal): Promise<RequestComplete> {
    let e = request(id)
    if (e.completion) return e.completion
    throwIfAborted(signal)
    let completion: RequestComplete
    let applyTurn = false
    const c = knownReceipt(e)
    const refusal = closed(c)
    if (e.request.action === "send" && e.turn && !canReplaySend(e)) {
      completion = { status: "failed", error: ambiguousSend(e.request) }
      applyTurn = true
    } else if (e.request.expiresAt <= now()) {
      completion = { status: "failed", error: e.request.action === "answer" && e.messageId !== null ? ambiguousAnswer()
        : failure("expired", "The request expired before its next native effect.") }
      applyTurn = e.turn !== null
    }
    else if (refusal) {
      completion = { status: "failed", error: e.request.action === "answer" && e.messageId !== null ? ambiguousAnswer()
        : e.request.action === "send" && e.turn !== null ? ambiguousSend(e.request) : refusal }
      applyTurn = e.turn !== null
    }
    else if (!c?.receipt) completion = { status: "failed", error: unknownReceipt() }
    else {
      const earlier = state().requests.slice(0, state().requests.findIndex(r => r.request.requestId === id))
        .some(r => r.request.commandId === e.request.commandId && r.request.action !== "read" && r.completion === null)
      if (earlier && e.request.action !== "read") throw new SessionRunnerError("request_in_progress", "An earlier native control request must be reconciled first.")
      try {
        if (e.request.action === "read") {
          const input = e.request.input
          const result = parseReadResult(await local(signal, s => adapter.read(structuredClone(c.receipt!), structuredClone(input), s)))
          completion = parseRequestComplete({ status: "done", outcome: { action: "read", result } })
        } else if (e.request.action === "send") {
          const input = e.request.input
          if (!e.turn) {
            const baseline = parseProgress(await local(signal, s => adapter.observe(structuredClone(c.receipt!), s)))
            throwIfAborted(signal)
            await saveRequest({ ...e, sendReplay: canReplaySend(e) ? "idempotent" : "at_most_once",
              turn: { messageId: e.messageId!, baselineMessageCount: baseline.messageCount ?? null, seenActive: false } })
            e = request(id)
          }
          throwIfAborted(signal)
          if (e.request.expiresAt <= now() || closed(c)) return performRequest(id, signal)
          const result = parseSendResult(await local(signal, s => adapter.send(structuredClone(c.receipt!), {
            ...structuredClone(input), messageId: e.messageId!,
          }, s)))
          if (result.messageId !== null && result.messageId !== e.messageId) throw new SessionRunnerError("invalid_data", "The adapter returned a different stable message ID.")
          completion = { status: "done", outcome: { action: "send", result } }
          applyTurn = true
        } else if (e.request.action === "answer") {
          const input = e.request.input
          const answer = adapter.answer
          if (!answer) {
            completion = { status: "failed", error: failure("answer_unsupported", "This computer can't take answers from here. Answer it on that computer.") }
          } else {
            const replay = e.messageId !== null
            if (!replay) {
              await saveRequest({ ...e, messageId: input.requestId })
              e = request(id)
            }
            throwIfAborted(signal)
            if (closed(c)) return performRequest(id, signal)
            try {
              await local(signal, s => answer.call(adapter, structuredClone(c.receipt!), structuredClone(input), s))
              completion = { status: "done", outcome: { action: "answer", result: { requestId: input.requestId, alreadyAnswered: false } } }
            } catch (error) {
              if (!replay || !staleRequest(error)) throw error
              completion = { status: "done", outcome: { action: "answer", result: { requestId: input.requestId, alreadyAnswered: true } } }
            }
          }
        } else if (e.request.input.messageId === null && e.messageId !== null && c.lastMessageId !== e.messageId) {
          completion = { status: "done", outcome: { action: "stop", result: { stopped: false, reason: "different_turn" } } }
        } else if (e.messageId === null) {
          completion = { status: "done", outcome: { action: "stop", result: { stopped: false, reason: null } } }
        } else {
          const result = parseStopResult(await local(signal, s => adapter.stop(structuredClone(c.receipt!), { messageId: e.messageId }, s)))
          completion = { status: "done", outcome: { action: "stop", result } }
        }
      } catch (error) {
        if (poisoned) throw error
        const latest = request(id)
        const proven = definitive(error)
        const uncertainSend = latest.request.action === "send" && latest.turn !== null
          && (proven?.code === "ambiguous_send" || (!canReplaySend(latest) && (signal.aborted || !proven)))
        if (uncertainSend) {
          completion = { status: "failed", error: ambiguousSend(latest.request) }
          applyTurn = true
        } else {
          if (signal.aborted) throw error
          if (!proven) throw error
          completion = { status: "failed", error: proven }
        }
      }
    }
    e = request(id)
    const updatedCommand = applyTurn && c && !c.reportRetirement && e.turn && c.lastMessageId !== e.messageId ? {
      ...command(c.command.commandId), turn: e.turn, lastMessageId: e.messageId, progress: null, reportedProgress: null,
    } : null
    await persist({ ...state(),
      requests: state().requests.map(r => r.request.requestId === id ? { ...e, completion } : r),
      commands: state().commands.map(c => updatedCommand && c.command.commandId === updatedCommand.command.commandId ? updatedCommand : c),
    })
    throwIfAborted(signal)
    return completion
  }

  async function reportProgress(id: string, progress: Progress, signal: AbortSignal, refresh = false): Promise<boolean> {
    const e = command(id)
    if (!e.receipt || closed(e)) return false
    const { receipt } = e
    try {
      const posted = await local(signal, async s => refresh
        ? transport.refreshReport?.(id, structuredClone(progress), s, structuredClone(receipt))
        : transport.report(id, structuredClone(progress), s, structuredClone(receipt)))
      if (refresh && posted === true) refreshedAt.set(id, progress.observedAt)
    }
    catch (error) {
      if (signal.aborted) throw error
      const rejection = parseProgressReportRejection(error)
      if (!rejection || rejection.code === "command_session_conflict") options.onProgressReportError?.(id, error)
      if (!rejection) throw error
      switch (rejection.code) {
        case "command_not_found":
        case "command_session_retired":
          await saveCommand({ ...e, progress: null, reportRetirement: rejection.code })
          break
        case "command_session_stale": {
          const lastObservedAt = Math.max(e.lastObservedAt ?? -1, rejection.lastObservedAt ?? -1)
          if (e.progress || lastObservedAt !== (e.lastObservedAt ?? -1)) {
            await saveCommand({ ...e, progress: null, lastObservedAt: lastObservedAt < 0 ? null : lastObservedAt })
          }
          break
        }
        case "command_session_conflict":
          if (e.progress) await saveCommand({ ...e, progress: null })
          break
      }
      return false
    }
    if (!refresh) await saveCommand({ ...e, progress: null, reportedProgress: progress })
    return true
  }
  async function watch(id: string, signal: AbortSignal): Promise<void> {
    let e = command(id)
    if (e.phase !== "delivered" || !e.receipt || !e.completionAcknowledged || closed(e)) return
    if (state().requests.some(r => r.request.commandId === id && r.request.action === "send" && r.completion === null)) return
    if (options.canReportProgress?.(id) === false) return
    if (e.progress) {
      if (!await reportProgress(id, e.progress, signal)) return
      e = command(id)
    }
    if (closed(e)) return
    let progress = parseProgress(await local(signal, s => adapter.observe(structuredClone(e.receipt!), s)))
    let turn = e.turn
    if (turn) {
      const active = progress.status === "running" || progress.status === "waiting"
      if (active && !turn.seenActive) turn = { ...turn, seenActive: true }
      const knownCounts = turn.baselineMessageCount !== null && progress.messageCount !== undefined
      const newMessages = turn.baselineMessageCount !== null && progress.messageCount !== undefined
        && progress.messageCount >= turn.baselineMessageCount + 2
      if (!active && !turn.seenActive && !newMessages) {
        progress = { ...progress, status: "running", waitingFor: null, finalText: "", error: null }
      } else if (!active && knownCounts && !newMessages) {
        progress = { ...progress, finalText: "" }
      }
    }
    if (progress.status === "running" || progress.status === "waiting") progress = { ...progress, finalText: "", error: null }
    // Normalize field order after turn/status shaping, just as the journal does.
    progress = parseProgress(progress)
    const nextObservedAt = () => integer(Math.max(progress.observedAt, Math.max(e.lastObservedAt ?? -1, refreshedAt.get(id) ?? -1) + 1))
    if (!sameProgress(e.reportedProgress, progress)) {
      progress = { ...progress, observedAt: nextObservedAt() }
      await saveCommand({ ...e, turn, progress, lastObservedAt: progress.observedAt })
      await reportProgress(id, progress, signal)
    } else {
      if (!same(turn, e.turn)) await saveCommand({ ...e, turn })
      if (transport.refreshReport && (progress.status === "running" || progress.status === "waiting")) {
        await reportProgress(id, { ...progress, observedAt: nextObservedAt() }, signal, true)
      }
    }
  }

  return {
    accept(input, signal) {
      return serialized(async () => {
        throwIfAborted(signal)
        const value = parseCommand(input)
        const existing = state().commands.find(e => e.command.commandId === value.commandId)
        if (existing && !same(existing.command, value)) throw new SessionRunnerError("command_conflict", "A command ID cannot be reused with different input.")
        if (!existing) {
          if (state().commands.length >= MAX_COMMAND_ENTRIES) throw new SessionRunnerError("journal_full", "Prune acknowledged commands before accepting more work.")
          const expired = value.kind === "remote_session_create" && value.expiresAt <= now()
          await persist({ ...state(), commands: [...state().commands, {
            command: value, creation, sendReplay, lastObservedAt: null,
            intendedSessionId: value.kind === "remote_session_attach" ? value.sessionId : sessionIdForCommand(value.commandId),
            phase: expired ? "failed" : "prepared", receipt: null,
            promptMessageId: value.prompt === null ? null : stableMessageId(value.commandId), turn: null, lastMessageId: null,
            completion: expired ? { status: "failed", error: failure("expired", "The command expired before creation.") } : null,
            completionAcknowledged: false, progress: null, reportedProgress: null, reportRetirement: null,
          }] })
        }
        await createPrepared(value.commandId, signal, !existing)
        throwIfAborted(signal)
        const completion = await deliver(value.commandId, signal)
        await flushCommand(value.commandId, signal)
        return structuredClone(completion)
      })
    },
    execute(input, signal) {
      return serialized(async () => {
        throwIfAborted(signal)
        const value = parseRequest(input)
        const existing = state().requests.find(e => e.request.requestId === value.requestId)
        if (existing && !same(existing.request, value)) throw new SessionRunnerError("request_conflict", "A request ID cannot be reused with different input.")
        if (!existing) {
          if (state().requests.length >= MAX_REQUEST_ENTRIES) throw new SessionRunnerError("journal_full", "Prune acknowledged requests before accepting more work.")
          const c = state().commands.find(c => c.command.commandId === value.commandId && c.phase === "delivered"
            && c.receipt?.sessionId === value.sessionId && c.receipt.workspaceId === value.workspaceId)
          const refusal = closed(c) ?? (c ? null : unknownReceipt())
          let completion: RequestComplete | null = refusal ? { status: "failed", error: refusal } : null
          if (c && completion === null && value.action === "answer") {
            const prior = state().requests.find(r => r.request.commandId === value.commandId && r.request.action === "answer"
              && r.request.input.requestId === value.input.requestId && r.completion?.status === "done")
            if (prior) completion = { status: "done", outcome: { action: "answer", result: { requestId: value.input.requestId, alreadyAnswered: true } } }
          }
          const id = value.action === "send" ? value.input.messageId ?? stableMessageId(value.requestId)
            : value.action === "stop" ? value.input.messageId ?? c?.lastMessageId ?? null : null
          if (c && completion === null && value.action === "send") {
            const prior = state().requests.find(r => r.request.commandId === value.commandId && r.messageId === id && r.request.action === "send")
            const original = c.promptMessageId === id ? { prompt: c.command.prompt, model: c.command.model } : null
            const fingerprint = original ?? (prior?.request.action === "send" ? prior.request.input : null)
            if (fingerprint && !same({ prompt: fingerprint.prompt, model: fingerprint.model }, { prompt: value.input.prompt, model: value.input.model })) {
              completion = { status: "failed", error: failure("message_conflict", "A stable message ID cannot be reused with different prompt or model input.") }
            } else if (original || prior?.completion?.status === "done") {
              completion = { status: "done", outcome: { action: "send", result: { messageId: id, alreadyPresent: true } } }
            }
          }
          await persist({ ...state(), requests: [...state().requests, { request: value, sendReplay, messageId: id, turn: null, completion, completionAcknowledged: false }] })
        }
        const completion = await performRequest(value.requestId, signal)
        await flushRequest(value.requestId, signal)
        return structuredClone(completion)
      })
    },
    reconcile(signal) {
      return serialized(async () => {
        throwIfAborted(signal)
        let firstError: unknown
        const attempt = async (operation: () => Promise<void>) => {
          throwIfAborted(signal)
          try { await operation() }
          catch (error) {
            if (signal.aborted || poisoned) throw error
            firstError ??= error
          }
        }
        for (const e of state().commands) await attempt(async () => {
          await createPrepared(e.command.commandId, signal)
          await deliver(e.command.commandId, signal)
          await flushCommand(e.command.commandId, signal)
        })
        for (const e of state().requests) await attempt(async () => {
          await performRequest(e.request.requestId, signal)
          await flushRequest(e.request.requestId, signal)
        })
        for (const e of state().commands) await attempt(() => watch(e.command.commandId, signal))
        if (firstError !== undefined) throw firstError
      })
    },
    inspect() { return serialized(async () => structuredClone(state())) },
    prune(pruneOptions = {}) {
      return serialized(async () => {
        const retainCommands = integer(pruneOptions.retainCommands ?? 128, 0, MAX_COMMAND_ENTRIES)
        const retainRequests = integer(pruneOptions.retainRequests ?? 128, 0, MAX_REQUEST_ENTRIES)
        const requests = [...state().requests]
        let toRemove = Math.max(0, requests.length - retainRequests)
        const retainedRequests = requests.filter(e => {
          if (toRemove > 0 && e.completionAcknowledged && e.request.expiresAt <= now()) { toRemove--; return false }
          return true
        })
        toRemove = Math.max(0, state().commands.length - retainCommands)
        const commands = state().commands.filter(e => {
          const terminal = e.reportRetirement !== null || e.phase === "failed" || e.reportedProgress?.status === "idle" || e.reportedProgress?.status === "error"
          const settled = revoked(e) || (terminal && e.progress === null)
          if (toRemove > 0 && settled && e.completionAcknowledged && e.command.expiresAt <= now()
            && !retainedRequests.some(r => r.request.commandId === e.command.commandId)) { toRemove--; return false }
          return true
        })
        if (commands.length !== state().commands.length || retainedRequests.length !== requests.length) {
          await persist({ ...state(), commands, requests: retainedRequests })
        }
        return structuredClone(state())
      })
    },
  }
}
