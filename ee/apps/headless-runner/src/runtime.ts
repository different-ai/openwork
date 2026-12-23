import { MAX_COMPRESSED_BYTES, reviewPresentation } from "@openwork/workbook"
import { createApp } from "./app.js"
import { BackgroundJobs } from "./background.js"
import { SessionEvents } from "./events.js"
import { withDriveFiles } from "./drive-blobs.js"
import { diskBlobStore, s3BlobStore } from "./blobs.js"
import { denResumeClient } from "./den-resume.js"
import { denIndexClient, denIndexJob, type IndexOutbox } from "./den-index.js"
import { createErrorReporter } from "./error-reporting.js"
import { REACTION_TOOL_NAMES } from "./reactions.js"
import { TASK_TOOL_NAMES } from "./tasks.js"
import { mediaTypeFor, SavedFiles, SAVED_FILE_TOOL_NAMES } from "./saved-files.js"
import { differentlyWorkspaces, type WorkbotMetadata } from "./differently-workspace.js"
import { DifferentlyComputerError, differentlyPolicy, sandboxLinks, sessionSandboxScope } from "./sandbox-links.js"
import { routeSessionComputers } from "./session-computers.js"
import type { Config, DifferentlyComputerConfig } from "./config.js"
import { FILE_TOOL_NAMES } from "./files.js"
import { agentChatMcpConnector, remoteMcpConnector } from "./mcp.js"
import { anthropicModel, createModelAdapter, openAIModel, openAIResponsesModel } from "./model.js"
import type { HeadlessModelAccess } from "@openwork-ee/headless-protocol"
import { PI_ENGINE, type Engine, type PiEngineOptions } from "./pi/contract.js"
import { LazyEngine } from "./pi/lazy.js"
import { gatewayModelCatalog } from "./model-catalog.js"
import { createModelProbe } from "./model-probe.js"
export { gatewayModelCatalog } from "./model-catalog.js"
import { Runner } from "./runner.js"
import { workbotTelemetryReporter } from "./workbot-telemetry.js"
import type { Store } from "./store.js"
import { grantVault } from "./resume-grants.js"
import { SelfResume } from "./self-resume.js"
import { denSiteLoginsClient } from "./site-logins.js"
import { SessionStorage } from "./storage/index.js"
import { readToolFile } from "./tool-files.js"
import type { SessionComputer } from "./types.js"
import type { CellsStore } from "./cells-store.js"
import type { MemoryResolver } from "./memory.js"
import { TraceJournal } from "./trace/journal.js"

const TRACE_FAILURE_REPORT_MS = 10 * 60_000

export type StepHost = { stepAlarm: true; wake: () => void }

export type EngineFactory = (options: Omit<PiEngineOptions, "host">) => Engine | Promise<Engine>

export type CellsHost = {
  memory?: MemoryResolver
  cells?: CellsStore
  indexHeld?: () => boolean
  createEngine?: EngineFactory
}

export async function createRuntime(config: Config, store: Store, stepHost?: StepHost, cellsHost: CellsHost = {}) {
  const errors = createErrorReporter(config.errorReporting)
  if (store.migrationError) {
    await errors.report({ code: "store_migration_failed", error: store.migrationError })
    throw store.migrationError
  }
  let traceFailureReported = 0
  const trace = new TraceJournal(store.db, {
    enabled: config.trace.enabled,
    limits: { retentionMs: config.trace.retentionMs },
    transaction: (fn) => store.transaction(fn),
    onError: (operation, error) => {
      const now = Date.now()
      if (now - traceFailureReported < TRACE_FAILURE_REPORT_MS) return
      traceFailureReported = now
      console.warn(`[headless-runner] trace not written ${JSON.stringify({ operation })}`)
      void errors.report({ code: "trace_write_failed", level: "warning", tags: { operation }, error })
    },
  })
  if (trace.enabled) store.trace = trace
  let recovered: number
  try {
    recovered = store.recoverInterruptedTurns()
  } catch (error) {
    await errors.report({ code: "startup_recovery_failed", error })
    throw error
  }
  const events = new SessionEvents()
  const background = new BackgroundJobs((job, error) => errors.report({ code: "background_job_failed", tags: { job }, error }))
  if (config.selfResume) {
    const held = cellsHost.indexHeld
    const outbox: IndexOutbox = held
      ? {
          pendingIndexUpdates: (now, limit) => (held() ? [] : store.pendingIndexUpdates(now, limit)),
          nextIndexUpdateAt: () => (held() ? null : store.nextIndexUpdateAt()),
          ackIndexUpdate: (sessionId, version) => store.ackIndexUpdate(sessionId, version),
          deferIndexUpdate: (sessionId, version, retryAt) => store.deferIndexUpdate(sessionId, version, retryAt),
          dropIndexUpdatesBefore: (createdBefore) => store.dropIndexUpdatesBefore(createdBefore),
          indexSnapshotAt: () => store.indexSnapshotAt(),
          indexSnapshotAll: (now) => store.indexSnapshotAll(now),
        }
      : store
    background.register(denIndexJob({ outbox, send: denIndexClient({ url: config.selfResume.denApiUrl, token: config.selfResume.callbackToken }), errors }))
  }
  const blobs = config.files.kind === "disk" ? diskBlobStore(config.files.directory) : config.files.kind === "s3" ? s3BlobStore(config.files) : null
  const files = blobs ? new SavedFiles(store, withDriveFiles(blobs, config.denCallback), config.fileLimits) : undefined
  const storage = new SessionStorage(store, blobs, { ...config.storage, contextCharBudget: config.limits.contextCharBudget }, errors)
  for (const job of storage.jobs()) background.register(job)
  let computer: SessionComputer | undefined
  if (config.computer || config.differently || config.denCallback) {
    const { Computers, COMPUTER_DEFAULTS, createComputerProvider, createDifferentlyProvider, verifyDifferentlyTemplate } = await import("@openwork-ee/headless-computer")
    const deps = {
      files,
      presentationReview: {
        enabled: (id: string) => store.getSession(id)?.officeVisualReview === true,
        maxBytes: MAX_COMPRESSED_BYTES,
        inspect: reviewPresentation,
      },
      readFile: (file: { name: string; bytes: Uint8Array }, counts: Parameters<typeof readToolFile>[1]) =>
        readToolFile({ name: file.name, mimeType: mediaTypeFor(file.name), data: Buffer.from(file.bytes).toString("base64") }, counts),
    }
    const legacy = config.computer ? new Computers({
      ...config.computer, provider: await createComputerProvider(config.computer),
      pauses: { set: (sessionId, dueAt) => store.setComputerPause(sessionId, dueAt), clear: (sessionId) => store.clearComputerPause(sessionId) },
    }, deps) : undefined
    const scopeOf = (sessionId: string) => sessionSandboxScope(store.getSession(sessionId))
    const metadataOf = (sessionId: string): WorkbotMetadata => {
      const session = store.getSession(sessionId)
      return { openwork: { orgId: sessionSandboxScope(session).organizationId, userId: session?.differentlyUserId, conversationId: sessionId } }
    }
    function create(connection: DifferentlyComputerConfig, policy: ReturnType<typeof differentlyPolicy>) {
      const workspaces = differentlyWorkspaces(connection)
      return {
        verifyTemplate: () => verifyDifferentlyTemplate({ ...connection, requiredCapabilities: policy.requiredCapabilities }),
        computer: new Computers({
          provider: createDifferentlyProvider({
            url: connection.url, apiKey: connection.apiKey, template: connection.template,
            requiredCapabilities: policy.requiredCapabilities,
            ...(connection.gateway ? { portMode: "gateway" } : {}),
          }),
          desktop: true, providerManagedLifecycle: true,
          idlePauseMs: connection.idlePauseMs, keepDays: connection.keepDays,
          beforeCreate: async sessionId => {
            const { use } = scopeOf(sessionId)
            await policy.allowCreate(use)
            if (use !== "workbot_computer") return
            const workspace = store.differentlyWorkspace(sessionId)
            if (workspace.id || workspace.creating) throw new DifferentlyComputerError("differently_disabled", "Open the original workspace to recover this computer.")
          },
          launchMetadata: async sessionId => await workspaces.supportsMetadata() ? metadataOf(sessionId) : undefined,
          openWorkspace: async sessionId => {
            const { use } = scopeOf(sessionId)
            if (use !== "workbot_computer") return null
            const read = () => store.differentlyWorkspace(sessionId)
            const state = read()
            if (!state.id && !state.creating) {
              if (store.workbotSandboxId(sessionId) || !await policy.portable().catch(() => false)) return null
              if (!await workspaces.verifyPortable().catch(() => {
                throw new DifferentlyComputerError("differently_connection", "Ask your admin to check the Differently workspace storage and published seed.")
              })) {
                store.saveDifferentlyWorkspace(sessionId, { legacyContract: true })
                return null
              }
              await verifyDifferentlyTemplate({ ...connection, requiredCapabilities: [...policy.requiredCapabilities, "workspace.restore"] }).catch(() => {
                throw new DifferentlyComputerError("differently_connection", "Ask your admin to check workspace restore support on the selected template's pools.")
              })
            } else if (!await workspaces.supportsMetadata()) {
              throw new DifferentlyComputerError("differently_connection", "Ask your workspace admin to verify the deployed Differently revision.")
            }
            return workspaces.open({ ids: metadataOf(sessionId), read, save: value => store.saveDifferentlyWorkspace(sessionId, value), allowNew: policy.portable })
          },
          boundSandboxId: sessionId => store.differentlyWorkspace(sessionId).result?.sandboxId ?? store.workbotSandboxId(sessionId),
          onResolved: (sessionId, box) => store.recordWorkbotSandbox(sessionId, box.ref.ref.sandboxId),
        }, deps),
      }
    }
    const onboarding = config.differently
    const pilot = onboarding && differentlyPolicy(onboarding)
    const links = config.denCallback && sandboxLinks({ den: config.denCallback, lifecycle: config.computerLifecycle, create })
    const computers = routeSessionComputers({
      store, legacy, links, defaults: COMPUTER_DEFAULTS,
      pilot: onboarding && pilot ? { ...pilot, ...create(onboarding, pilot), organizationId: onboarding.organizationId } : undefined,
    })
    if (legacy) background.register({
      name: "computer-pause",
      nextAt: () => store.nextComputerPauseAt(),
      run: async () => {
        for (const sessionId of store.dueComputerPauses(Date.now())) await computers.pauseIdle(sessionId)
      },
    })
    computer = computers
  }
  store.onChange = (sessionId, messageId, status) => events.emit(sessionId, { type: "changed", messageId, ...(status ? { status } : {}) })
  const modelFetch: typeof fetch = (input, init) => fetch(input, init)
  const resume = config.selfResume
    ? new SelfResume({
        store,
        vault: grantVault(config.selfResume.grantKey),
        exchange: denResumeClient({ url: config.selfResume.denApiUrl, token: config.selfResume.callbackToken }),
        errors,
      })
    : undefined
  const model = config.model.protocol === "anthropic"
    ? anthropicModel({ baseUrl: config.model.baseUrl, maxOutputTokens: config.model.maxOutputTokens, fetch: modelFetch })
    : config.model.protocol === "openai-responses"
      ? openAIResponsesModel({ baseUrl: config.model.baseUrl, maxOutputTokens: config.model.maxOutputTokens, fetch: modelFetch })
      : openAIModel({ baseUrl: config.model.baseUrl, maxOutputTokens: config.model.maxOutputTokens, fetch: modelFetch })
  const common = {
    store,
    model,
    defaultModel: config.model.model,
    defaultModelApiKey: config.model.defaultApiKey,
    modelForAccess: (access: HeadlessModelAccess) => createModelAdapter(access, { maxOutputTokens: config.model.maxOutputTokens, fetch: modelFetch }),
    agentChatMcp: config.mcp ? agentChatMcpConnector(config.mcp.url) : undefined,
    events,
    files,
    computer,
    resume,
  }
  const runner = new Runner({
    ...common,
    mcp: config.mcp
      ? remoteMcpConnector({
          url: config.mcp.url,
          allowlist: config.mcp.toolAllowlist,
          reservedNames: new Set([...FILE_TOOL_NAMES, ...SAVED_FILE_TOOL_NAMES, ...REACTION_TOOL_NAMES, ...TASK_TOOL_NAMES, ...(computer?.toolNames ?? []), ...(computer?.desktopTools?.map(tool => tool.name) ?? [])]),
        })
      : undefined,
    limits: config.limits,
    systemPrompt: config.systemPrompt,
    errors,
    workbotTelemetry: workbotTelemetryReporter(config),
    siteLogins: denSiteLoginsClient(config.selfResume),
    storage,
    ...(cellsHost.memory ? { memory: cellsHost.memory } : {}),
    ...(stepHost ? { stepAlarm: stepHost.stepAlarm, wake: stepHost.wake } : {}),
    ...(trace.enabled ? { trace, ...(config.trace.runnerVersion ? { runnerVersion: config.trace.runnerVersion } : {}) } : {}),
  })
  const steps = runner.recoverSteps()
  const engine = await cellsHost.createEngine?.({ ...common, limits: { ...config.limits, maxOutputTokens: config.model.maxOutputTokens } })
  if (engine) {
    await engine.recover()
    background.register({ name: "pi-engine-wake", nextAt: () => engine.nextWakeAt(), run: () => engine.wake() })
    background.register({
      name: "pi-session-deletion",
      nextAt: () => (!(engine instanceof LazyEngine) || engine.loaded) && store.pendingPiDeletions().length ? 0 : null,
      run: async () => {
        await Promise.all(store.pendingPiDeletions().map((id) => store.completePiDeletion(id, () => engine.deleteSession(id))))
      },
    })
  }
  const app = createApp({ store, runner, engine, apiToken: config.apiToken, healthConfig: config, computerFleet: config, models: gatewayModelCatalog(config), modelProbe: createModelProbe(config, modelFetch), events, files, computer, errors, cells: cellsHost.cells, memory: cellsHost.memory, storage, trace })
  return {
    app,
    runner,
    engine,
    idle: async () => { await Promise.all([runner.idle(), engine?.idle()]) },
    shutdown: async () => {
      await Promise.all([runner.shutdown(), engine?.shutdown()])
      await resume?.settled()
    },
    recovered,
    steps,
    blobKind: blobs?.kind ?? "off",
    computer,
    background,
    storage,
    events,
    selfResume: resume
      ? {
          sweep: () =>
            runner.selfResume(({ sessionId, messageId, credentials }, session) => {
              if (session?.engine !== PI_ENGINE) return undefined
              if (!engine?.owns(sessionId) || store.piDeletionInProgress(sessionId)) return { ok: false }
              if (credentials.readOnly) return { ok: false }
              const { mcpToken, modelAccess, resumeGrant } = credentials
              return store.withPiOperation(sessionId, () =>
                engine.send({ sessionId, messageId, prompt: "", credentials: { agentChatToken: mcpToken, ...(modelAccess ? { modelAccess } : {}), resumeGrant } }),
              )
            }).then(
              () => undefined,
              (error: unknown) => {
                console.error("[headless-runner] self-resume sweep failed", { error: error instanceof Error ? error.message : "unknown" })
                return errors.report({ code: "resume_sweep_failed", error })
              },
            ),
          nextSweepAt: () => resume.nextSweepAt(),
        }
      : undefined,
  }
}
