import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { buildCliTarGz } from "../scripts/pack-cli.ts"
import {
  applyModelBehavior, behaviorWakeAt, isBehaviorAvailable, modelBehaviorPlan,
  type ModelBehavior, type ModelBehaviorPlan,
} from "#extension-schema"
import { compileModelBehaviors } from "../src/model-behavior.ts"

const persistent = `
import type { ModelBehavior } from "@openwork/types/extensions"

export const persistent = {
  label: "Persistent",
  description: "Allow the model to work for up to 24 hours.",
  available({ model, route }) {
    return (
      route.protocol === "openai.responses" &&
      model.capabilities.includes("persistent-reasoning")
    )
  },
  configure({ request }) {
    const { effort, ...reasoning } = request.reasoning ?? {}
    return {
      ...request,
      reasoning: {
        ...reasoning,
        experimental: {
          persistent: { deadline: "24h" },
        },
      },
      tools: [...(request.tools ?? []), { type: "clock" }],
    }
  },
  async onEvent(event, { session }) {
    if (event.type === "provider.rest") {
      await session.sleepUntil(event.wakeAt)
    }
  },
} satisfies ModelBehavior
`
const economical = `
export const economical = {
  label: "Economical",
  configure({ request }) {
    return {
      ...request,
      max_output_tokens: 2000,
      reasoning: { effort: "low" },
    }
  },
} satisfies ModelBehavior
`

const financial = `
export const financialReview = {
  label: 'Financial review',
  available: ({ route }) => route.protocol === 'openai.responses',
  configure: ({ request }) => ({
    ...request,
    instructions: [
      request.instructions,
      "Verify every financial calculation.",
      "Identify assumptions and cite source documents.",
      "Flag discrepancies before concluding.",
    ].join("\\n"),
    reasoning: { effort: "high" },
    max_output_tokens: 16_000,
  }),
} satisfies ModelBehavior`

function one(source: string): ModelBehaviorPlan {
  const plans = compileModelBehaviors(source)
  assert.equal(plans.length, 1)
  assert.ok(plans[0])
  return plans[0]
}

test("Persistent compiles to reviewable data with a capability and a single host-owned wake operation", () => {
  const plan = one(persistent)
  assert.deepEqual(plan, {
    id: "persistent", protocol: "openai.responses", label: "Persistent",
    description: "Allow the model to work for up to 24 hours.",
    capability: "persistent-reasoning", persistent: { deadline: "24h", clock: true, sleepUntilWake: true },
  })
  const route = { protocol: "openai.responses" }
  const model = { capabilities: ["persistent-reasoning"] }
  assert.equal(isBehaviorAvailable(plan, { route, model }), true)
  assert.equal(isBehaviorAvailable(plan, { route, model: { capabilities: [] } }), false)
  assert.equal(isBehaviorAvailable(plan, { route: { protocol: "openai.chat" }, model }), false)
  const input = {
    reasoning: { effort: "high", summary: "auto", experimental: { keep: true } },
    tools: [{ type: "clock" }, { type: "function", name: "search" }],
    instructions: "Current rules", metadata: { keep: true },
  }
  const result = applyModelBehavior(plan, input)
  assert.deepEqual(result, {
    ...input,
    reasoning: { summary: "auto", experimental: { keep: true, persistent: { deadline: "24h" } } },
    tools: [{ type: "function", name: "search" }, { type: "clock" }],
  })
  assert.deepEqual(applyModelBehavior(plan, result), result)
  assert.equal(input.reasoning.effort, "high")
  assert.equal(behaviorWakeAt(plan, { type: "provider.rest", wakeAt: 1200 }), 1200)
  assert.equal(behaviorWakeAt(plan, { type: "provider.message", wakeAt: 1200 }), undefined)
  for (const wakeAt of [0, -1, Infinity, NaN, 3.4, Number.MAX_SAFE_INTEGER + 1, undefined]) {
    assert.equal(behaviorWakeAt(plan, { type: "provider.rest", wakeAt }), undefined)
  }
})

test("scheduled behaviors can combine hosted continuation with independent caps and instructions", () => {
  const plan = one(persistent.replace("...request,", `...request,
    max_output_tokens: 700, instructions: [request.instructions, "Check assumptions."].join("\\n"),`))
  const request = applyModelBehavior(plan, { instructions: "Existing", reasoning: { effort: "high" } })
  assert.equal(request.max_output_tokens, 700)
  assert.equal(request.instructions, "Existing\nCheck assumptions.")
  assert.deepEqual(request.reasoning, { experimental: { persistent: { deadline: "24h" } } })
  assert.deepEqual(request.tools, [{ type: "clock" }])
})

test("independent named exports preserve stricter token limits, existing reasoning, tools and instructions", () => {
  const plans = compileModelBehaviors(economical + financial)
  assert.deepEqual(plans.map(plan => plan.id), ["economical", "financialReview"])
  const [cheap, review] = plans
  assert.ok(cheap && review)
  const input = { reasoning: { effort: "high", summary: "auto" }, tools: [{ type: "function" }], max_output_tokens: 500 }
  assert.deepEqual(applyModelBehavior(cheap, input), {
    ...input, reasoning: { effort: "low", summary: "auto" },
  })
  assert.equal(applyModelBehavior(cheap, {}).max_output_tokens, 2000)
  assert.equal(behaviorWakeAt(cheap, { type: "provider.rest", wakeAt: 123 }), undefined)
  assert.deepEqual(applyModelBehavior(review, { instructions: "System policy" }), {
    instructions: "System policy\nVerify every financial calculation.\nIdentify assumptions and cite source documents.\nFlag discrepancies before concluding.",
    max_output_tokens: 16000, reasoning: { effort: "high" },
  })
  for (const instructions of [undefined, "", "System policy"]) {
    const prepared = applyModelBehavior(review, { instructions })
    assert.deepEqual(applyModelBehavior(review, prepared), prepared)
  }
  assert.deepEqual(one(financial.replace(/\n/g, " ")), review)
  assert.ok(isBehaviorAvailable(review, { route: { protocol: "openai.responses" }, model: { capabilities: [] } }))
  assert.ok(!isBehaviorAvailable(review, { route: { protocol: "other" }, model: { capabilities: [] } }))
})

test("the author types support the proposed ordinary TypeScript methods", () => {
  const source = {
    label: "Persistent",
    available({ model, route }) {
      return route.protocol === "openai.responses" && model.capabilities.includes("persistent-reasoning")
    },
    configure({ request }) {
      const { effort, ...reasoning } = request.reasoning ?? {}
      return {
        ...request,
        reasoning: { ...reasoning, experimental: { persistent: { deadline: "24h" } } },
        tools: [...(request.tools ?? []), { type: "clock" }],
      }
    },
    async onEvent(event, { session }) {
      if (event.type === "provider.rest") {
        await session.sleepUntil(event.wakeAt)
      }
    },
  } satisfies ModelBehavior
  const input = { reasoning: { effort: "high" }, tools: [{ type: "function" }] }
  assert.deepEqual(applyModelBehavior(one(persistent), input), source.configure({ request: input }))
})

test("reject malformed entries, unrecognized effects and nonliteral values without execution or secret reflection", () => {
  const secret = "never-log-this-test-value"
  const action = 'globalThis.__owModelBehaviorMustNotRun = "' + secret + '"'
  for (const source of [
    "", persistent + persistent, economical + "; const extra = 1", action + "\n" + economical,
    'import "side-effects"\n' + economical, "export default " + economical, economical + "}",
    economical.replace("label:", "label: 'a', label:"), economical.replace("label:", "get label() { " + action + " }, label:"),
    economical.replace("return {", action + "; return {"), economical.replace("2000", "(" + action + ")"),
    economical.replace("...request,", "...request, ...other,"), economical.replace("...request,", ""),
    economical.replace("...request,", "...request, endpoint: 'https://invalid',"),
    economical.replace("{ request }", "{ request = {} }"), economical.replace("2000", "0"),
    economical.replace("2000", "32769"), economical.replace("2000", "2000.1"),
    economical.replace("low", "arbitrary"), economical.replace("economical", "constructor"),
    financial.replace("request.instructions,", ""), financial.replace("16_000", "f()"),
    financial.replace('"Verify every financial calculation."', "'a'.repeat(10)"),
    financial.replace("request.instructions,", "request.instructions, ..." + action + ","),
    financial.replace("Verify every financial calculation.", "A".repeat(4097)),
    persistent.replace("clock", "network"), persistent.replace("24h", "48h"),
    persistent.replace("const { effort, ...reasoning }", "const { ...reasoning }"),
    persistent.replace("&&", "||"), persistent.replace("model.capabilities", "user.capabilities"),
    persistent.replace("request.tools ?? []", "[]"), persistent.replace("event.wakeAt", "Date.now()"),
    persistent.replace("await session.sleepUntil(event.wakeAt)", action),
    persistent.replace("provider.rest", "provider.message"), persistent.replace("async onEvent", "async onCancel"),
    persistent.replace("...request,", "...request, max_output_tokens: 0,"),
    " ".repeat(65537), Array.from({ length: 9 }, (_, i) => economical.replace("economical", "economic" + i)).join("\n"),
  ]) {
    assert.throws(() => compileModelBehaviors(source), error => error instanceof Error &&
      error.message.startsWith("Model behavior") && !error.message.includes(secret))
  }
  assert.equal(Object.hasOwn(globalThis, "__owModelBehaviorMustNotRun"), false)
  assert.throws(() => compileModelBehaviors(economical, "entry.js"))
})

test("revalidate plans supplied as JSON independently of the TypeScript compiler", () => {
  const plan = one(persistent)
  for (const patch of [
    { authorization: "token" }, { protocol: "other" }, { capability: undefined }, { effort: "high" },
    { persistent: { ...plan.persistent, sleepUntilWake: false } },
    { persistent: { ...plan.persistent, deadline: "36h" } },
    { persistent: { ...plan.persistent, endpoint: "https://invalid" } },
  ]) assert.equal(modelBehaviorPlan.safeParse({ ...plan, ...patch }).success, false)
  for (const patch of [
    { label: "spoof\u202e" }, { appendInstructions: "bad\u0000text" }, { maxOutputTokens: 0 }, { effort: "invalid" },
    { maxOutputTokens: undefined, effort: undefined }, { capability: "persistent-reasoning" },
  ]) assert.equal(modelBehaviorPlan.safeParse({ ...one(economical), ...patch }).success, false)
})

test("custom behaviors cannot impersonate native effort options", () => {
  const ordinary = one(economical)
  for (const label of ["Persistent", "𝐏𝐞𝐫𝐬𝐢𝐬𝐭𝐞𝐧𝐭", "Persistent + Fast", "default", "Par défaut", "По умолчанию",
    "Predefinito", "LOW", "High + Fast", "x-high", "Extra high", "Medium", "Ｍａｘ", "Fast", "None", "Minimal"]) {
    assert.equal(modelBehaviorPlan.safeParse({ ...ordinary, label }).success, false)
  }
  assert.equal(modelBehaviorPlan.safeParse({ ...one(persistent), label: "Default" }).success, false)
  assert.equal(modelBehaviorPlan.safeParse({ ...ordinary, label: "Low latency" }).success, true)
})

test("the packaged CLI builds and reviews a data-only release from standalone server source", context => {
  const root = mkdtempSync(join(tmpdir(), "behavior-package-"))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const packed = buildCliTarGz(join(import.meta.dirname, ".."))
  const unpack = spawnSync("tar", ["-xz", "-C", root], { input: packed })
  assert.equal(unpack.status, 0, unpack.stderr.toString())
  const run = (...args: string[]) => spawnSync(process.execPath,
    [join(root, "bin/openwork.mjs"), "extensions", ...args, "--json"],
    { cwd: root, encoding: "utf8", env: { HOME: root } })
  const sdk = run("sdk", "--out", "openwork.d.ts")
  assert.equal(sdk.status, 0, sdk.stderr)
  const definitions = readFileSync(join(root, "openwork.d.ts"), "utf8")
  assert.match(definitions, /declare module "@openwork\/sdk"/)
  assert.match(definitions, /export type ModelBehavior =/)
  assert.doesNotMatch(definitions, /from "zod"/)
  const entry = join(root, "server.ts")
  function configure(source: string, permissions: string[]) {
    writeFileSync(entry, source)
    writeFileSync(join(root, "openwork.json"), JSON.stringify({
      name: "sample", version: "1.0.0", server: "./server.ts", permissions,
    }))
  }
  const modify = ["models.request.modify"]
  const schedule = [...modify, "sessions.schedule"]
  for (const [source, permissions, file] of [
    [persistent, schedule, "clock.json"],
    [economical + financial, modify, "ordinary.json"],
  ] as const) {
    configure(source, permissions)
    const build = run("build", root, "--out", file)
    assert.equal(build.status, 0, build.stderr)
    const release = JSON.parse(readFileSync(join(root, file), "utf8"))
    assert.deepEqual(release.behaviors, compileModelBehaviors(source))
    assert.deepEqual(release.behaviorPermissions, permissions)
    assert.equal(release.variants?.[0]?.behavior, source === persistent ? "openai.responses.persistent" : undefined)
    assert.equal(release.server, undefined)
    assert.equal(release.client, undefined)
    assert.equal(release.backend, undefined)
    const review = run("review", file)
    assert.equal(review.status, 0, review.stderr)
    assert.equal(JSON.parse(review.stdout).digest, JSON.parse(build.stdout).digest)
  }
  for (const [source, permissions] of [[persistent, modify], [economical, schedule], [economical, []]] as const) {
    configure(source, [...permissions])
    const denied = run("build", root, "--out", "denied.json")
    assert.equal(denied.status, 1)
    assert.match(denied.stderr, /invalid_extension/)
  }
})
