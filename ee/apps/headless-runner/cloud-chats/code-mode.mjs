import { Intrinsics, QuickJS } from "quickjs-wasi"

export const scriptToolName = "run_script"
const scriptPermission = "Run a script"
const bytes = new TextEncoder()
const sourceLimit = 16_384
const resultLimit = 32_768
const toolDataLimit = 262_144
const maxCalls = 12
const memoryLimit = 8 * 1024 * 1024
const maxFuel = 512
const maxMicrotasks = 2_000
const wallMs = 240_000
const supportedName = /^[A-Za-z0-9_-]{1,128}$/
const internalNames = new Set(["execute", scriptToolName, "constructor", "__proto__", "prototype"])
const setup = `(names, invoke) => {
  const stringify = JSON.stringify;
  for (const callable of [function () {}, async function () {}, function* () {}, async function* () {}]) {
    Object.defineProperty(Object.getPrototypeOf(callable), "constructor", { value: undefined });
  }
  delete globalThis.eval;
  delete globalThis.Function;
  const tools = Object.create(null);
  for (let index = 0; index < names.length; index++) {
    const name = names[index];
    tools[name] = Object.freeze(async input => {
      const payload = stringify(input ?? {});
      if (typeof payload !== "string") throw new Error("Use JSON tool arguments.");
      return await invoke(index, payload);
    });
  }
  Object.defineProperty(globalThis, "tools", { value: Object.freeze(tools) });
  return async main => {
    const value = await main();
    return typeof value === "string" ? value : stringify(value) ?? "";
  };
}`

function checkedText(value, limit, message) {
  if (value.length > limit || bytes.encode(value).length > limit) throw new Error(message)
  return value
}

function outputText(result) {
  if (typeof result === "string") return result
  let text = ""
  for (const part of result?.content ?? []) {
    if (part.type !== "text") continue
    text = checkedText(text ? `${text}\n${part.text}` : part.text, toolDataLimit, "The action result is too large for a script.")
  }
  return text
}

function untilAborted(promise, signal) {
  signal.throwIfAborted()
  let abort
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject)
  }).finally(() => signal.removeEventListener("abort", abort))
}

export async function runCodeMode({ wasm, code, registry, context, timeoutMs = wallMs }) {
  if (!(wasm instanceof WebAssembly.Module)) throw new Error("Scripts aren’t available on this server.")
  if (typeof code !== "string" || !code.trim()) throw new Error("Provide a script to run.")
  checkedText(code, sourceLimit, "The script is too long. Use a shorter script.")
  if (!context.callID || !context.messageID || !context.sessionID) throw new Error("The script is missing its chat reference.")
  const timeout = new AbortController()
  const ended = new AbortController()
  const timer = setTimeout(() => timeout.abort(new Error("The script ran out of time.")), timeoutMs)
  const signal = AbortSignal.any([context.signal, timeout.signal, ended.signal])
  const started = Date.now()
  const scriptContext = { ...context, origin: "code", signal }
  const queue = []
  let fuel = maxFuel
  let microtasks = maxMicrotasks
  let count = 0
  let tooMany = false
  let vm
  try {
    signal.throwIfAborted()
    const readOnly = context.agent === "plan" || context.rootAgent === "plan"
    const tools = registry.list(scriptContext).filter(tool =>
      supportedName.test(tool.name) && !internalNames.has(tool.name) && (!readOnly || tool.effect === "read"))
    vm = await QuickJS.create({ wasm, memoryLimit, maxStackSize: 128 * 1024,
      intrinsics: Intrinsics.EVAL | Intrinsics.JSON | Intrinsics.PROMISE | Intrinsics.MAP_SET | Intrinsics.TYPED_ARRAYS,
      wasi: () => ({ fd_write: () => 8 }),
      interruptHandler: () => --fuel <= 0 || signal.aborted || Date.now() - started >= timeoutMs,
    })
    const { result, main } = vm.withScope(scope => {
      const catalog = vm.newArray()
      tools.forEach((tool, index) => catalog.setProp(String(index), vm.newString(tool.name)))
      const invoke = vm.newFunction("invoke", (index, payload) => {
        if (tooMany || count >= maxCalls) {
          tooMany = true
          return vm.undefined
        }
        const name = index?.isNumber ? tools[index.toNumber()]?.name : undefined
        if (!name || !payload?.isString) return vm.undefined
        const callID = `${context.callID}:code:${++count}`
        try {
          const text = checkedText(payload.toString(), toolDataLimit, "The action arguments are too large.")
          const deferred = vm.newPromise()
          queue.push({ name, text, callID, deferred })
          return deferred.handle
        } catch {
          throw "The script couldn’t prepare this action. Check its argument size."
        }
      })
      const setupFn = vm.evalCode(setup)
      const wrapper = vm.callFunction(setupFn, vm.undefined, catalog, invoke)
      const script = vm.evalCode(`(async () => {\n"use strict";\n${code}\n})`, "script.js")
      return { main: scope.escape(wrapper), result: scope.escape(script) }
    })
    const pending = vm.callFunction(main, vm.undefined, result)
    const engine = vm._getExports()
    while (true) {
      while (engine.qjs_is_job_pending()) {
        if (--microtasks < 0) throw new Error("The script queued too much work.")
        if (engine.qjs_execute_pending_job() < 0) throw new Error("The script couldn’t finish its queued work.")
      }
      if (fuel <= 0) throw new Error("The script used too much processing time.")
      signal.throwIfAborted()
      if (tooMany) throw new Error(`A script can call at most ${maxCalls} actions.`)
      if (pending.promiseState !== 0) break
      const next = queue.shift()
      if (!next) throw new Error("The script is waiting for work that cannot finish.")
      try {
        const result = await untilAborted(Promise.resolve().then(() => {
          signal.throwIfAborted()
          return registry.run(next.name, JSON.parse(next.text), { ...scriptContext, callID: next.callID })
        }), signal)
        const text = checkedText(outputText(result), toolDataLimit, "The action result is too large for a script.")
        vm.newString(text).consume(value => next.deferred.resolve(value))
      } catch (error) {
        signal.throwIfAborted()
        const message = error instanceof Error ? error.message : "The action was denied or couldn’t finish."
        vm.newString(message.slice(0, 2_000)).consume(value => next.deferred.reject(value))
      }
    }
    const settled = await vm.resolvePromise(pending)
    if (settled.error) throw new Error("The script couldn’t finish. Use only the available actions and catch errors from individual actions.")
    return checkedText(settled.value.toString(), resultLimit, "The script result is too large. Return a smaller result.")
  } catch (error) {
    if (fuel <= 0) throw new Error("The script used too much processing time.")
    signal.throwIfAborted()
    throw error
  } finally {
    ended.abort()
    clearTimeout(timer)
    vm?.dispose()
  }
}

export function askBeforeScript(event) {
  if (event.action === scriptPermission && event.effect === "allow") event.effect = "ask"
}

export function codeModeTool({ wasm, registry, storage, approval, resolveContext, permission }) {
  if (!(wasm instanceof WebAssembly.Module) || typeof registry?.list !== "function" || typeof registry?.run !== "function" ||
      typeof storage?.transaction !== "function" || typeof approval !== "function" ||
      typeof resolveContext !== "function" || typeof permission?.assert !== "function") return null
  return {
    name: scriptToolName,
    description: "Run a short JavaScript script with this chat’s tools. Use await tools.read({path}), await tools.write({path, content}), or the exact names and input fields of the other chat tools. Results are text. Return a summary. Await each action. No network, imports or timers.",
    input: { type: "object", properties: { code: { type: "string", maxLength: sourceLimit } }, required: ["code"], additionalProperties: false },
    options: { codemode: false, permission: scriptPermission },
    async execute({ code }, { sessionID, messageID, id: callID, agent, signal }) {
      if (typeof code !== "string" || !code.trim()) throw new Error("Provide a script to run.")
      checkedText(code, sourceLimit, "The script is too long. Use a shorter script.")
      const { rootID, rootAgent } = await resolveContext({ sessionID, agent, signal, origin: "code" })
      const mode = await approval(rootID)
      if (mode !== "ask" && mode !== "auto") throw new Error("Could not verify the chat’s approval settings.")
      if (mode === "ask" && (code.length > 2_000 || /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\p{Cc}]/u.test(code.replace(/[\n\t]/g, "")))) {
        throw new Error("The full script can’t be shown for approval. Use a shorter script with visible characters.")
      }
      signal.throwIfAborted()
      const key = `cloud-chat:script:${JSON.stringify([sessionID, messageID, callID])}`
      await storage.transaction(async tx => {
        if (await tx.get(key)) throw new Error("This script already started. Check the results before making further changes.")
        await tx.put(key, true)
      })
      signal.throwIfAborted()
      if (mode === "ask") {
        await permission.assert({ sessionID: rootID, agent: rootAgent ?? agent, source: { type: "tool", messageID, id: callID }, action: scriptPermission,
          resources: [code], metadata: { description: code } })
      }
      signal.throwIfAborted()
      const text = await runCodeMode({ wasm, code, registry, context: { sessionID, rootID, rootAgent, messageID, callID, agent, signal } })
      return { content: [{ type: "text", text: text || "The script finished without returning a result." }] }
    },
  }
}
