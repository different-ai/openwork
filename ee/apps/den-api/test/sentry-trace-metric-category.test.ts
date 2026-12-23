import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

const require = createRequire(import.meta.url)

for (const sdk of ["@sentry/hono", "@sentry/node"]) {
  test(`${sdk} categorizes trace_metric envelopes as trace metrics`, () => {
    const requireFromSdk = createRequire(require.resolve(sdk))
    const { envelopeItemTypeToDataCategory } = requireFromSdk("@sentry/core")

    assert.equal(envelopeItemTypeToDataCategory("trace_metric"), "trace_metric")
  })
}
