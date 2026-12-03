import assert from "node:assert/strict"
import { test } from "node:test"
import { shouldRegisterSentryEsmLoaderHooks } from "@openwork-ee/utils/observability"

test("the default samples one eighth of process startups, unless the replica rate is overridden", () => {
  assert.equal(shouldRegisterSentryEsmLoaderHooks({}, () => 0.124), true)
  assert.equal(shouldRegisterSentryEsmLoaderHooks({}, () => 0.125), false)
  assert.equal(shouldRegisterSentryEsmLoaderHooks({ DEN_SENTRY_ESM_HOOK_SAMPLE_RATE: "0" }, () => 0), false)
})

test("fixed hook modes do not sample", () => {
  const unexpectedDraw = () => assert.fail("fixed modes must not draw a sample")
  assert.equal(shouldRegisterSentryEsmLoaderHooks({ DEN_SENTRY_ESM_HOOK_MODE: "always_on" }, unexpectedDraw), true)
  assert.equal(shouldRegisterSentryEsmLoaderHooks({ DEN_SENTRY_ESM_HOOK_MODE: "always_off" }, unexpectedDraw), false)
})

test("sampled compares the startup draw with the replica rate", () => {
  const sampled = { DEN_SENTRY_ESM_HOOK_MODE: "sampled", SENTRY_TRACES_SAMPLE_RATE: "1" }
  assert.equal(shouldRegisterSentryEsmLoaderHooks(sampled, () => 0.124), true)
  assert.equal(shouldRegisterSentryEsmLoaderHooks(sampled, () => 0.125), false)
  const custom = { ...sampled, DEN_SENTRY_ESM_HOOK_SAMPLE_RATE: "0.25" }
  assert.equal(shouldRegisterSentryEsmLoaderHooks(custom, () => 0.249), true)
  assert.equal(shouldRegisterSentryEsmLoaderHooks(custom, () => 0.25), false)
  assert.equal(shouldRegisterSentryEsmLoaderHooks({ ...sampled, DEN_SENTRY_ESM_HOOK_SAMPLE_RATE: "0" }, () => 0), false)
  assert.equal(shouldRegisterSentryEsmLoaderHooks({ ...sampled, DEN_SENTRY_ESM_HOOK_SAMPLE_RATE: "1" }, () => 0.999), true)
})

test("invalid hook settings identify the environment variable", () => {
  assert.throws(() => shouldRegisterSentryEsmLoaderHooks({ DEN_SENTRY_ESM_HOOK_MODE: "sometimes" }), /DEN_SENTRY_ESM_HOOK_MODE/)
  for (const rate of ["-0.01", "1.01", "NaN", "Infinity", "12.5%"]) {
    assert.throws(() => shouldRegisterSentryEsmLoaderHooks({
      DEN_SENTRY_ESM_HOOK_MODE: "sampled",
      DEN_SENTRY_ESM_HOOK_SAMPLE_RATE: rate,
    }), /DEN_SENTRY_ESM_HOOK_SAMPLE_RATE/)
  }
})
