import { SELF_RESUMED_ERRORS } from "../self-resume.js"
import { PI_ENGINE, type Engine, type PiEngineOptions, type PiSignalInput, type PiSignalResult, type PiStorageHost } from "./contract.js"
import type { SendInput } from "../runner.js"

export class LazyEngine implements Engine {
  private loading: Promise<Engine> | undefined
  private engine: Engine | undefined

  constructor(private readonly options: Omit<PiEngineOptions, "host">, private readonly loadHost: () => Promise<PiStorageHost>) {}

  get cold(): boolean {
    return !this.engine && !this.loading
  }

  get loaded(): boolean {
    return this.engine !== undefined
  }

  owns(sessionId: string): boolean {
    return this.options.store.sessionEngine(sessionId) === PI_ENGINE
  }

  private load(): Promise<Engine> {
    this.loading ??= (async () => {
      const { PiEngine } = await import("./engine.js")
      const host = await this.loadHost()
      return this.engine = new PiEngine({ ...this.options, host })
    })().finally(() => { this.loading = undefined })
    return this.loading
  }

  async send(input: SendInput) {
    return (await (this.engine ?? this.load())).send(input)
  }

  async abort(sessionId: string, messageId?: string) {
    return (await (this.engine ?? this.load())).abort(sessionId, messageId)
  }

  async deleteSession(sessionId: string) {
    await (await (this.engine ?? this.load())).deleteSession(sessionId)
  }

  async signal(input: PiSignalInput): Promise<PiSignalResult> {
    const engine = await (this.engine ?? this.load())
    return engine.signal?.(input) ?? "not_found"
  }

  async recover() {
    const engine = this.engine ?? this.loading
    if (engine) await (await engine).recover()
    else if (this.options.store.hasPiRecovery(SELF_RESUMED_ERRORS)) await (await this.load()).recover()
  }

  nextWakeAt(): number | null {
    return this.engine?.nextWakeAt() ?? null
  }

  async wake() {
    await this.engine?.wake()
  }

  async idle() {
    await (await (this.engine ?? this.loading))?.idle()
  }

  async shutdown() {
    await (await (this.engine ?? this.loading))?.shutdown()
  }
}
