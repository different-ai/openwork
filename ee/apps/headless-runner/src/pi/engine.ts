import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import type { ImageContent } from "@earendil-works/pi-ai"
import { createRegistry, defineExtension, Harness, InboxDoc, LiveDoc, type CommitObservation, type CommitPublication, type Conversation, type Extension, type LiveState, type Registry, type RegistryReader, type Storage, type SubmissionId, type SubmissionRecord, type UserInput } from "@earendil-works/pi-durable"
import { z } from "zod"
import { isAgentChatTool, type ToolSession } from "../mcp.js"
import { createModelAdapter, ModelError } from "../model.js"
import { agentChatSystem, attachmentNote, MAX_QUEUED_PER_SESSION, MCP_CONNECT_RETRY_MS, sentAt, type SendInput, type SendResult } from "../runner.js"
import { asAttachment } from "../saved-files.js"
import { SELF_RESUMED_ERRORS } from "../self-resume.js"
import type { Session, Turn } from "../store.js"
import { attachmentSchema, type Attachment } from "../types.js"
import { PI_ENGINE, type Engine, type PiCredentials, type PiEngineOptions, type PiModelCall, type PiModelFailure, type PiWake } from "./contract.js"
import { createPiModels, PI_MODEL_RETRY } from "./model.js"
import { isPending, PiProjection, readSubmissions } from "./projection.js"
import { agentChatTools } from "./tools.js"

const context = BACKGROUND_CONTEXT
const HEARTBEAT_MS = 10_000
const IDLE_GRACE_MS = 1_000
const WAKE_FOLLOWUPS = { type: "write", entry: { kind: "openwork.wake-followups", model: [] } } as const

type Job = {
  turn: Turn
  credentials: PiCredentials
  controller: AbortController
  mcp: ToolSession | null
  ready: boolean
  extension?: Extension
  preparation?: Promise<void>
  failure?: string
}

type Lane = {
  session: Session
  storage: Storage
  registry: Registry
  jobs: Map<string, Job>
  records: Map<SubmissionId, SubmissionRecord>
  projection: PiProjection
  publications: CommitPublication[]
  live?: Readonly<LiveState>
  root?: Conversation
  system?: string
  harness?: Harness
  observation?: CommitObservation
  liveObservation?: CommitObservation
  drainScheduled?: boolean
  closing?: boolean
  aborting?: boolean
  heartbeatAt?: number
  closeTimer?: ReturnType<typeof setTimeout>
  fault?: unknown
  storageFault?: Error
}


function owned(session: Session | null): session is Session {
  return session?.engine === PI_ENGINE
}

function pending(phase: Lane) {
  return [...phase.records.values()].filter(isPending)
}

function suspended(turn: Turn) {
  return turn.status === "interrupted" && SELF_RESUMED_ERRORS.some(error => error === turn.error)
}

function unfinished(turn: Turn) {
  return turn.status === "queued" || turn.status === "running" || suspended(turn)
}

function currentRecord(lane: Lane) {
  const id = lane.live?.run?.inputs[0]
  return id === undefined ? undefined : lane.records.get(id)
}

function currentJob(lane: Lane) {
  const id = currentRecord(lane)?.requestId
  return id === undefined ? undefined : lane.jobs.get(id)
}

function requireHealthyStorage(lane: Lane | undefined) {
  if (lane?.storageFault) throw lane.storageFault
}

function requiresOpenLane(lane: Lane) {
  return Boolean(lane.fault || pending(lane).length || lane.harness?.wake().active || lane.publications.length)
}

function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const aborted = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted)
      resolve()
    }, ms)
    signal?.addEventListener("abort", aborted, { once: true })
  })
}

function closeToolSession(session: ToolSession | null) {
  return session?.close().catch(() => undefined)
}

function setUnref(timer: ReturnType<typeof setTimeout>) {
  if (timer && typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref()
}

function gatedRegistry(lane: Lane): RegistryReader {
  return {
    subscribe: listener => lane.registry.subscribe(listener),
    snapshot() {
      const registry = lane.registry.snapshot()
      if (!lane.harness || lane.aborting || currentJob(lane)?.ready) return registry
      return { installed: () => registry.installed(), extension: name => registry.extension(name), sections: () => registry.sections(), tools: () => registry.tools(), tasks: () => [], task: () => undefined }
    },
  }
}

export class PiEngine implements Engine {
  private readonly lanes = new Map<string, Lane>()
  private readonly tails = new Map<string, Promise<unknown>>()
  private readonly releases = new Set<Promise<void>>()
  private stopping = false

  constructor(private readonly options: PiEngineOptions) {}

  owns(sessionId: string): boolean {
    return owned(this.options.store.getSession(sessionId))
  }

  private now() {
    return (this.options.now ?? Date.now)()
  }

  private serial<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(action)
    this.tails.set(sessionId, next)
    return next.finally(() => {
      if (this.tails.get(sessionId) === next) this.tails.delete(sessionId)
    })
  }

  async send(input: SendInput): Promise<SendResult> {
    return this.serial(input.sessionId, () => this.accept(input))
  }

  private async accept(input: SendInput): Promise<SendResult> {
    const { store } = this.options
    const { sessionId, messageId } = input
    const session = store.getSession(sessionId)
    if (!owned(session) || this.stopping) return { ok: false, error: "unknown_session" }
    requireHealthyStorage(this.lanes.get(sessionId))
    const existing = store.getTurn(sessionId, messageId)
    const { agentChatToken, modelAccess, resumeGrant, ...other } = input.credentials
    if (session.profile !== "agent_chat" || (existing && existing.profile !== session.profile) || !agentChatToken || Object.values(other).some(value => value !== undefined) || input.execution || (input.attachments?.length && (!session.files || !this.options.files))) {
      return { ok: false, error: "invalid_agent_chat_turn" }
    }
    if (!this.options.agentChatMcp) return { ok: false, error: "agent_chat_unavailable" }
    const credentials = { agentChatToken, modelAccess, resumeGrant }
    if (existing && !suspended(existing)) {
      const present = this.lanes.get(sessionId)
      const matchesModel = !modelAccess || Boolean(existing.model && (!input.model || input.model === existing.model))
      if (existing.status === "queued" && !present?.jobs.has(messageId) && matchesModel && (!existing.modelAccessRequired || modelAccess)) {
        const lane = present ?? await this.open(session)
        requireHealthyStorage(lane)
        if (modelAccess) store.requireModelAccess(sessionId, messageId)
        this.hold(lane, existing, credentials)
        await this.remember(existing, credentials)
        await this.resumePending(lane)
      }
      return { ok: true, state: "already_present", turn: existing }
    }
    if (modelAccess) {
      if (!(existing ? existing.model : input.model)) return { ok: false, error: "model_required" }
      if (existing?.model && input.model && input.model !== existing.model) return { ok: false, error: "model_mismatch" }
    }
    if (existing?.modelAccessRequired && !modelAccess) return { ok: true, state: "already_present", turn: existing }
    const lane = await this.open(session)
    const recovered = existing && store.getTurn(sessionId, messageId)
    if (recovered && !suspended(recovered) && recovered.status !== "queued") return { ok: true, state: "already_present", turn: recovered }
    const prior = [...lane.records.values()].find(record => record.requestId === messageId)
    if (!prior && pending(lane).filter(record => record.status === "queued").length >= MAX_QUEUED_PER_SESSION) return { ok: false, error: "too_many_queued" }
    const attachments: Attachment[] = []
    if (!existing) {
      for (const id of input.attachments ?? []) {
        const saved = store.getSavedFile(sessionId, id)
        if (!saved) return { ok: false, error: "unknown_file" }
        attachments.push(asAttachment(saved.file))
      }
    }
    if (input.interrupt && !prior) await this.abortLane(lane, undefined, true)
    requireHealthyStorage(lane)
    const turn = existing ?? store.admitTurn({ sessionId, messageId, prompt: input.prompt, model: input.model ?? null, attachments, modelAccessRequired: Boolean(modelAccess) })
    if (!existing) {
      if (store.onChange) store.onChange(sessionId, messageId, "queued")
      else this.options.events?.emit(sessionId, { type: "changed", messageId, status: "queued" })
    }
    if (existing && modelAccess) store.requireModelAccess(sessionId, messageId)
    this.hold(lane, turn, credentials)
    await this.remember(turn, credentials)
    if (!prior) {
      const prompt = existing ? store.waitingPrompts(sessionId, [messageId]).get(messageId) ?? input.prompt : input.prompt
      const admitted = await this.admit(lane, turn, prompt, existing ? this.storedAttachments(turn) : attachments)
      if (!admitted) throw new Error("pi_admission_refused_after_turn_created")
    }
    await this.resumePending(lane)
    return { ok: true, state: existing ? "resumed" : "accepted", turn: store.getTurn(sessionId, messageId) ?? turn }
  }

  private storedAttachments({ sessionId, messageId }: Turn): Attachment[] {
    const row = this.options.store.db.prepare("SELECT attachments FROM turns WHERE session_id = ? AND message_id = ?").get(sessionId, messageId)
    const stored = z.object({ attachments: z.string().nullable() }).parse(row).attachments
    return stored ? z.array(attachmentSchema).parse(JSON.parse(stored)) : []
  }

  private async withAttachments(session: Session, text: string, attachments: Attachment[]): Promise<UserInput> {
    const { id, files: enabled } = session
    const { files, computer } = this.options
    if (!enabled || !files) return `${text}\n${attachmentNote(attachments)}`
    const hasComputer = session.computer && computer && computer.available?.(id) !== false
    const texts = [text]
    const images: ImageContent[] = []
    for (const { id: fileId, name } of attachments) {
      const opened = await files.reading(id, fileId).catch(() => null)
      if (!opened) {
        texts.push(`[${name} is no longer available.]`)
        continue
      }
      const { text: reading, image, document } = opened.reading
      const unreadable = !image && !document && reading.startsWith("[Can't open")
      texts.push(hasComputer && unreadable
        ? `[Attached: ${name}, id ${fileId}. It is on your computer in /workspace/files; use bash to work with it and look to see the results.]`
        : `[Attached: ${name}, id ${fileId}]\n${reading}${document ? "\n[The PDF itself is not included in the model input.]" : ""}`)
      if (image) images.push({ type: "image", data: image.data, mimeType: image.mediaType })
    }
    const expanded = texts.join("\n\n")
    return images.length ? [{ type: "text", text: expanded }, ...images] : expanded
  }

  private async admit(lane: Lane, turn: Turn, prompt: string, attachments: Attachment[]) {
    const root = lane.root
    if (!root) throw new Error("pi_conversation_not_open")
    const text = `[Sent ${sentAt(turn.createdAt, lane.session.timeZone)}]\n${prompt}`
    const content = attachments.length ? await this.withAttachments(lane.session, text, attachments) : text
    await this.arm(lane, { active: true })
    return root.commit(async tx => {
      const old = await tx.submissionByRequest(root.id, turn.messageId)
      if (old) return old.id
      const inbox = await tx.doc(InboxDoc, root.id)
      if (inbox.items.filter(item => item.mode !== "write").length >= MAX_QUEUED_PER_SESSION) return null
      return root.admit(tx, { type: "input", requestId: turn.messageId, content, whenBusy: "followUp" })
    }, context)
  }

  private hold(lane: Lane, turn: Turn, credentials: PiCredentials) {
    if (lane.jobs.has(turn.messageId)) return
    lane.jobs.set(turn.messageId, { turn, credentials, controller: new AbortController(), mcp: null, ready: false })
  }

  private async remember(turn: Turn, credentials: PiCredentials) {
    const { resume } = this.options
    if (!resume || !credentials.resumeGrant) return
    resume.remember(turn.sessionId, turn.messageId, credentials.resumeGrant)
    await resume.settled()
  }

  private async arm(lane: Lane, wake: PiWake) {
    requireHealthyStorage(lane)
    await this.options.host.externalWake?.(lane.session.id, wake)
    requireHealthyStorage(lane)
  }

  private async resumePending(lane: Lane) {
    requireHealthyStorage(lane)
    this.drain(lane)
    this.syncJob(lane)
    const first = pending(lane)[0]
    const harness = lane.harness
    if (!first?.requestId || !harness || !lane.jobs.has(first.requestId)) return
    await this.arm(lane, { active: true })
    if (first.status === "queued" && !lane.live?.run) await this.nudgeFollowers(lane)
    harness.resume()
  }

  private async open(session: Session, provided?: { storage: Storage; records: SubmissionRecord[]; projection: PiProjection }) {
    const existing = this.lanes.get(session.id)
    if (existing) {
      if (existing.closeTimer !== undefined) clearTimeout(existing.closeTimer)
      existing.closeTimer = undefined
      if (existing.fault) throw existing.fault
      existing.session = session
      return existing
    }
    const storage = provided?.storage ?? await this.options.host.open(session.id)
    const lane: Lane = { session, storage, projection: provided?.projection ?? new PiProjection(this.options.store, session.id),
      registry: createRegistry(), jobs: new Map(), records: new Map(), publications: [] }
    try {
      const records = provided?.records ?? await readSubmissions(storage)
      if (!provided) await lane.projection.reconcile(storage, records, () => false)
      for (const record of records) if (isPending(record)) lane.records.set(record.id, record)
      await this.openHarness(lane)
      requireHealthyStorage(lane)
      this.lanes.set(session.id, lane)
      this.closeWhenIdle(lane)
      return lane
    } catch (error) {
      const close = lane.harness ? lane.harness.close(context) : storage.close(context)
      await close.catch(() => undefined)
      if (lane.storageFault) this.lanes.set(session.id, lane)
      throw lane.storageFault ?? error
    }
  }

  private failStorage(lane: Lane, error: unknown) {
    if (lane.storageFault) return
    lane.storageFault = new Error("pi_storage_failed", { cause: error })
    lane.fault = lane.storageFault
    try {
      this.options.host.storageFailed?.(lane.session.id, error)
    } catch {
    }
    for (const job of lane.jobs.values()) job.controller.abort()
  }

  private async openHarness(lane: Lane) {
    const { limits, host } = this.options
    const contextWindow = Math.max(1, Math.floor(limits.contextCharBudget / 4))
    const maxOutputTokens = limits.maxOutputTokens ?? 16_384
    const modelOptions = {
      resolve: () => this.modelCall(lane), contextWindow, maxOutputTokens,
      onFailure: (failure: PiModelFailure) => {
        if (lane.storageFault) return
        const job = currentJob(lane)
        if (job) lane.projection.noteFailure(job.turn.messageId, failure, { ...job.credentials, modelApiKey: this.options.defaultModelApiKey })
      },
    }
    const stream = createPiModels({
      ...modelOptions,
      onText: delta => this.textEvent(lane, delta),
      onReset: () => this.textEvent(lane, "", true),
    })
    const compaction = createPiModels({ ...modelOptions, onFailure: failure => {
      if (lane.live?.compactions?.some(status => status.blocking)) modelOptions.onFailure(failure)
    } })
    const models = Object.assign(stream.models, { completeSimple: compaction.models.completeSimple.bind(compaction.models) })
    const harness = await Harness.open(lane.storage, {
      models, registry: gatedRegistry(lane), now: this.options.now,
      ...(host.externalWake ? { onWake: wake => {
        const job = currentJob(lane)
        const state = job && !job.ready ? { ...wake, active: true } : wake
        void this.arm(lane, state).catch(() => undefined)
      } } : {}),
      settings: {
        followUpMode: "one-at-a-time", afterFailedRun: "continue", retry: PI_MODEL_RETRY,
        progress: { partialIntervalMs: 25, persistWithinMs: 50 },
        compaction: { enabled: true, reserveTokens: Math.min(maxOutputTokens, Math.floor(contextWindow / 4)), keepRecentTokens: Math.floor(contextWindow / 2), backgroundTokens: 0 },
      },
      onReport: report => {
        if (report.kind === "storage_failed") this.failStorage(lane, report.error)
      },
    }, context)
    lane.harness = harness
    void harness.closed.then(end => {
      if (end.kind === "failed") this.failStorage(lane, end.error)
    })
    const root = await harness.root(context)
    lane.root = root
    lane.system = this.system(lane.session)
    const maxTurns = Number.isFinite(limits.maxSteps) && limits.maxSteps > 0 ? limits.maxSteps : null
    await root.configure({ model: stream.model, instructions: lane.system, maxTurns }, context)
    const live = await harness.observeDoc(LiveDoc, root.id, {
      advance: call => { if (call.kind === "value") lane.live = call.value },
      end() {},
    }, context)
    lane.live = live?.value
    lane.liveObservation = live
    lane.observation = harness.observeCommits({ advance: publication => this.onCommit(lane, publication), end() {} })
  }

  private system(session: Session) {
    const files = Boolean(session.files && this.options.files)
    const computer = session.computer && this.options.computer?.available?.(session.id) !== false ? this.options.computer : undefined
    return agentChatSystem(session, { files, computer: Boolean(computer), desktop: Boolean(computer && session.desktop && computer.desktopTools?.length) })
  }

  private onCommit(lane: Lane, publication: CommitPublication) {
    if (lane.storageFault) return
    let project = false
    for (const change of publication.changes) {
      if (change.type === "submission" && change.value.requestId !== undefined && change.value.type === "input") {
        lane.records.set(change.value.id, change.value)
        project = true
      }
      if (change.type === "entry") project = true
    }
    if (project) lane.publications.push(publication)
    if (lane.drainScheduled) return
    lane.drainScheduled = true
    queueMicrotask(() => {
      lane.drainScheduled = false
      this.drain(lane)
    })
  }

  private drain(lane: Lane) {
    if (lane.fault) return
    try {
      while (lane.publications.length) {
        const publication = lane.publications[0]
        lane.projection.apply(publication, id => lane.jobs.has(id))
        lane.publications.shift()
      }
      const running = currentRecord(lane)
      if (running?.requestId && lane.jobs.has(running.requestId) && !lane.closing) lane.projection.projectStatus(running, true)
      for (const [submissionId, record] of lane.records) {
        if (isPending(record)) continue
        lane.records.delete(submissionId)
        if (record.requestId === undefined) continue
        const job = lane.jobs.get(record.requestId)
        if (job) this.release(lane, record.requestId, job)
      }
      this.syncJob(lane)
      this.closeWhenIdle(lane)
    } catch {
      lane.fault = new Error("pi_projection_failed")
    }
  }

  private syncJob(lane: Lane) {
    const job = currentJob(lane)
    if (!job || job.ready || job.preparation || lane.closing || lane.aborting || lane.storageFault || this.stopping) return
    job.preparation = this.prepare(lane, job).catch(() => {
      lane.fault ??= new Error("pi_turn_setup_failed")
    }).finally(() => { job.preparation = undefined })
  }

  private async prepare(lane: Lane, job: Job) {
    await this.arm(lane, { active: true })
    if (lane.closing || lane.aborting || currentJob(lane) !== job) return
    if (!this.hasModel(job)) job.failure = "model_credentials_missing"
    else {
      try {
        job.mcp = await this.connect(job.credentials.agentChatToken, job.controller.signal)
        if (!job.mcp.tools.some(spec => isAgentChatTool(spec.name))) job.failure = "mcp_unavailable"
      } catch {
        if (job.controller.signal.aborted) return
        job.failure = "mcp_unavailable"
      }
    }
    if (currentJob(lane) !== job || lane.closing || lane.aborting || job.controller.signal.aborted) {
      await closeToolSession(job.mcp)
      job.mcp = null
      return
    }
    if (job.failure) lane.projection.noteOutcome(job.turn.messageId, job.failure)
    const session = this.options.store.getSession(lane.session.id) ?? lane.session
    const { registry, root } = lane
    const system = this.system(session)
    if (system !== lane.system && root) {
      await root.configure({ instructions: system }, context)
      if (currentJob(lane) !== job || lane.closing || lane.aborting || job.controller.signal.aborted) return
      lane.system = system
    }
    const { extension } = agentChatTools({ session, store: this.options.store, mcpTools: job.mcp?.tools ?? [], mcp: () => job.mcp, files: this.options.files, computer: this.options.computer })
    job.extension = defineExtension({ ...extension, tools: extension.tools?.map(tool => ({ ...tool, execute: (args, api, invocation) => {
      if (currentJob(lane) !== job || lane.aborting || job.controller.signal.aborted) throw new Error("pi_turn_inactive")
      this.options.events?.emit(session.id, { type: "tool", messageId: job.turn.messageId, step: Math.max(0, (lane.live?.run?.turns ?? 1) - 1), tool: tool.name })
      return tool.execute(args, api, invocation)
    } })) })
    job.ready = true
    registry.install(job.extension)
    lane.harness?.resume()
  }

  private async connect(token: string, signal: AbortSignal) {
    const connector = this.options.agentChatMcp
    if (!connector) throw new Error("mcp_unavailable")
    for (let attempt = 0; ; attempt += 1) {
      signal.throwIfAborted()
      try {
        return await connector({ token, signal })
      } catch (error) {
        if (signal.aborted || attempt >= MCP_CONNECT_RETRY_MS.length) throw error
        await delay(MCP_CONNECT_RETRY_MS[attempt], signal)
      }
    }
  }

  private hasModel(job: Job) {
    return Boolean((!this.options.store.modelAccessRequired(job.turn.sessionId, job.turn.messageId) || job.credentials.modelAccess) && (job.credentials.modelAccess?.apiKey ?? job.credentials.modelApiKey ?? this.options.defaultModelApiKey))
  }

  private modelCall(lane: Lane): PiModelCall | null {
    const job = currentJob(lane)
    if (!job || lane.closing || lane.aborting || job.controller.signal.aborted) return null
    if (job.failure) {
      const code = job.failure
      return { client: { complete: async () => { throw new ModelError(code, code, false) } }, apiKey: "", model: this.options.defaultModel }
    }
    const { modelAccess, modelApiKey } = job.credentials
    const apiKey = modelAccess?.apiKey ?? modelApiKey ?? this.options.defaultModelApiKey
    if (!apiKey) return null
    const model = job.turn.model ?? this.options.defaultModel
    if (!modelAccess) return { client: this.options.model, apiKey, model }
    const scoped = this.options.modelForAccess?.(modelAccess) ?? createModelAdapter(modelAccess, { maxOutputTokens: this.options.limits.maxOutputTokens ?? 16_384 })
    return { client: { complete: input => scoped.complete({ ...input, sessionId: lane.session.id }) }, apiKey, model }
  }

  private textEvent(lane: Lane, delta: string, reset?: boolean) {
    if (lane.storageFault) return
    const messageId = currentRecord(lane)?.requestId
    if (messageId === undefined) return
    this.options.events?.emit(lane.session.id, { type: "text", messageId, step: lane.live?.run?.turns ?? 0, delta, ...(reset ? { reset } : {}) })
  }

  private release(lane: Lane, id: string, job: Job) {
    lane.jobs.delete(id)
    job.controller.abort()
    if (job.extension && lane.registry.snapshot().extension(job.extension.name) === job.extension) lane.registry.uninstall(job.extension)
    const cleanup = Promise.resolve(job.preparation).then(async () => {
      await closeToolSession(job.mcp)
      job.mcp = null
      job.credentials = { agentChatToken: "" }
    })
    this.releases.add(cleanup)
    void cleanup.finally(() => this.releases.delete(cleanup))
  }

  abort(sessionId: string, messageId?: string): Promise<boolean> {
    return this.serial(sessionId, async () => {
      const { store } = this.options
      const session = store.getSession(sessionId)
      if (!owned(session) || this.stopping) return false
      const matches = (turn: Turn) => unfinished(turn) && (messageId === undefined || turn.messageId === messageId)
      const lane = this.lanes.get(sessionId) ?? (store.listTurns(sessionId).some(matches) ? await this.open(session) : null)
      if (!lane) return false
      const stopped = await this.abortLane(lane, messageId)
      requireHealthyStorage(lane)
      const pendingIds = new Set(pending(lane).map(record => record.requestId))
      const orphans = store.listTurns(sessionId).filter(turn => matches(turn) && !pendingIds.has(turn.messageId))
      for (const turn of orphans) store.setTurnStatus(sessionId, turn.messageId, "aborted")
      return stopped || Boolean(orphans.length)
    })
  }

  private async abortLane(lane: Lane, messageId?: string, supersede = false) {
    requireHealthyStorage(lane)
    const { root, harness } = lane
    if (!root || !harness) return false
    this.drain(lane)
    const records = pending(lane).filter(record => messageId === undefined || record.requestId === messageId)
    if (!records.length) return false
    for (const record of records) {
      if (record.requestId === undefined) continue
      if (supersede) lane.projection.noteOutcome(record.requestId, "superseded")
    }
    if (messageId === undefined) {
      lane.aborting = true
      try {
        await this.arm(lane, { active: true })
        await root.abort(context)
      } finally {
        lane.aborting = false
      }
      this.drain(lane)
      return true
    }
    const record = records[0]
    const requested = await harness.abortSubmission(record.id, context)
    if (requested === "already_placed") {
      const task = lane.live?.run
      if (!task?.inputs.includes(record.id)) return false
      lane.aborting = true
      try {
        await this.arm(lane, { active: true })
        await harness.abortTask(task.taskId, context)
        harness.resume()
        const submission = await harness.submission(record.id, context)
        await submission?.wait(context)
      } finally {
        lane.aborting = false
      }
      this.drain(lane)
      await this.resumePending(lane)
    }
    this.drain(lane)
    return requested === "aborted" || requested === "already_placed"
  }

  private async nudgeFollowers(lane: Lane) {
    if (!lane.root) return
    await lane.root.submit(WAKE_FOLLOWUPS, context)
    this.drain(lane)
  }

  async recover() {
    if (this.stopping) return
    const sessions = new Map<string, Turn[]>()
    for (const turn of this.options.store.piRecoveryTurns(SELF_RESUMED_ERRORS)) {
      const group = sessions.get(turn.sessionId) ?? []
      group.push(turn)
      sessions.set(turn.sessionId, group)
    }
    await Promise.all([...sessions].map(([id, turns]) => this.serial(id, () => this.recoverSession(id, turns))))
  }

  private async recoverSession(sessionId: string, turns: Turn[]) {
    const { store, host } = this.options
    const session = store.getSession(sessionId)
    if (!owned(session) || this.lanes.has(sessionId)) return
    const storage = await host.open(sessionId)
    let handedOff = false
    try {
      const records = await readSubmissions(storage)
      const projection = new PiProjection(store, sessionId)
      await projection.reconcile(storage, records, () => false)
      const recovered = await Promise.all(turns.map(async prior => {
        const turn = store.getTurn(sessionId, prior.messageId)
        if (!turn || (turn.status !== "queued" && !suspended(turn))) return null
        const credentials = await this.refresh(turn)
        return credentials ? { turn, credentials } : null
      }))
      if (!recovered.some(item => item !== null)) return
      handedOff = true
      const lane = await this.open(session, { storage, records, projection })
      for (const item of recovered) {
        if (!item) continue
        const { turn, credentials } = item
        this.hold(lane, turn, credentials)
        if (!records.some(record => record.requestId === turn.messageId)) {
          const prompt = store.waitingPrompts(sessionId, [turn.messageId]).get(turn.messageId)
          if (prompt !== undefined) await this.admit(lane, turn, prompt, this.storedAttachments(turn))
        }
      }
      await this.resumePending(lane)
    } finally {
      if (!handedOff) await storage.close(context)
    }
  }

  private async refresh(turn: Turn): Promise<PiCredentials | null> {
    const resume = this.options.resume
    if (!resume || !this.options.agentChatMcp) return null
    const { sessionId, messageId } = turn
    try {
      const grant = await resume.keptGrant(sessionId, messageId)
      if (!grant) return null
      const fresh = await resume.refresh(sessionId, messageId, grant)
      if (!fresh?.mcpToken || fresh.readOnly || (turn.modelAccessRequired && !fresh.modelAccess)) return null
      if (fresh.modelAccess && turn.model) this.options.store.requireModelAccess(sessionId, messageId)
      return { agentChatToken: fresh.mcpToken, modelAccess: fresh.modelAccess, resumeGrant: grant }
    } catch {
      return null
    }
  }

  nextWakeAt(): number | null {
    let next: number | null = null
    for (const lane of this.lanes.values()) {
      const wake = lane.harness?.wake()
      if (!wake || lane.closing || lane.fault) continue
      const preparing = Boolean(currentJob(lane)?.preparation)
      lane.heartbeatAt = wake.active || preparing ? lane.heartbeatAt ?? this.now() + HEARTBEAT_MS : undefined
      for (const at of [lane.heartbeatAt, wake.at]) if (at !== undefined) next = next === null ? at : Math.min(next, at)
    }
    return next
  }

  async wake() {
    if (this.stopping) return
    await Promise.all([...this.lanes.values()].map(lane => this.serial(lane.session.id, async () => {
      const harness = lane.harness
      if (!harness || lane.closing || lane.fault) return
      const wake = harness.wake()
      const now = this.now()
      if (lane.heartbeatAt !== undefined && lane.heartbeatAt <= now) lane.heartbeatAt = undefined
      if (wake.active || currentJob(lane)?.preparation || (wake.at !== undefined && wake.at <= now)) {
        await this.arm(lane, { active: true })
        harness.resume()
      }
      this.drain(lane)
    })))
  }

  async idle() {
    for (;;) {
      if (this.tails.size) await Promise.allSettled([...this.tails.values()])
      if (this.releases.size) await Promise.all([...this.releases])
      const working = [...this.lanes.values()].some(lane => {
        if (lane.fault) throw lane.fault
        const wake = lane.harness?.wake()
        return lane.publications.length || currentJob(lane)?.preparation || wake?.active || wake?.at !== undefined
      })
      if (!working && !this.tails.size && !this.releases.size) break
      await delay(5)
    }
    await this.options.resume?.settled()
  }

  private closeWhenIdle(lane: Lane) {
    if (lane.closing || lane.closeTimer !== undefined || requiresOpenLane(lane)) return
    lane.closeTimer = setTimeout(() => {
      lane.closeTimer = undefined
      void this.serial(lane.session.id, async () => {
        if (!requiresOpenLane(lane) && this.lanes.get(lane.session.id) === lane) await this.close(lane)
      }).catch(() => undefined)
    }, this.options.idleGraceMs ?? IDLE_GRACE_MS)
    setUnref(lane.closeTimer)
  }

  private async close(lane: Lane, shutdown = false) {
    lane.closing = true
    if (lane.closeTimer !== undefined) clearTimeout(lane.closeTimer)
    for (const job of lane.jobs.values()) job.controller.abort()
    try {
      await lane.harness?.close(context).catch(error => {
        if (!lane.storageFault) throw error
      })
      this.drain(lane)
      if (shutdown && !lane.storageFault) {
        for (const record of pending(lane)) {
          if (record.status === "placed" && record.requestId && lane.jobs.has(record.requestId)) {
            this.options.store.setTurnStatus(lane.session.id, record.requestId, "interrupted", "runner_shutdown")
          }
        }
      }
    } finally {
      lane.observation?.detach()
      lane.liveObservation?.detach()
      for (const [id, job] of lane.jobs) this.release(lane, id, job)
      this.lanes.delete(lane.session.id)
      if (!lane.storageFault) await this.arm(lane, { active: false })
    }
  }

  deleteSession(sessionId: string) {
    return this.serial(sessionId, async () => {
      const lane = this.lanes.get(sessionId)
      if (lane) {
        requireHealthyStorage(lane)
        await this.close(lane)
        requireHealthyStorage(lane)
      }
      await this.options.host.destroy(sessionId)
    })
  }

  async shutdown() {
    this.stopping = true
    await Promise.allSettled([...this.tails.values()])
    await Promise.all([...this.lanes.values()].map(lane => this.serial(lane.session.id, () => this.close(lane, true))))
    await Promise.all([...this.releases])
    await this.options.resume?.settled()
  }
}
