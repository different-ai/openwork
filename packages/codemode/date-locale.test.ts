import { expect, test } from "bun:test"
import { Effect } from "effect"
import * as StandardCodeMode from "./src/standard.js"

const execute = (code: string) => Effect.runPromise(StandardCodeMode.execute({
  code, tools: {}, limits: { timeoutMs: 5000, maxToolCalls: 10, maxOutputBytes: 100000 },
}))

for (const instant of ["2026-01-15T02:30:00Z", "2026-07-15T02:30:00Z"]) {
  for (const method of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
    test(`${method} honors explicit locales and winter/summer time zones: ${instant}`, async () => {
      const options = { timeZone: "America/Los_Angeles", timeZoneName: "short" } as const
      const result = await execute(`return new Date(${JSON.stringify(instant)}).${method}(["de-DE", "en-US"], ${JSON.stringify(options)});`)
      expect(result).toMatchObject({ ok: true, value: new Date(instant)[method](["de-DE", "en-US"], options) })
    })
  }
}

test("locale formatting defaults to UTC without changing supplied options", async () => {
  const instant = "2026-01-15T02:30:00Z"
  const result = await execute(`
    const options = { hour: "2-digit", minute: "2-digit", hour12: false };
    const date = new Date(${JSON.stringify(instant)});
    return [date.toLocaleString("en-GB", options), options.timeZone, date.toLocaleString()];
  `)
  expect(result).toMatchObject({ ok: true, value: [
    new Date(instant).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }),
    null,
    new Date(instant).toLocaleString("en-US", { timeZone: "UTC" }),
  ] })
})

test("invalid time zones and null options throw catchable errors", async () => {
  const result = await execute(`
    const errors = [];
    for (const options of [{ timeZone: "Not/A_Zone" }, null]) {
      try { new Date().toLocaleString("en-US", options); } catch (error) { errors.push(error.name); }
    }
    return errors;
  `)
  expect(result).toMatchObject({ ok: true, value: ["RangeError", "TypeError"] })
})

test("invalid dates retain native behavior", async () => {
  expect(await execute('return new Date(NaN).toLocaleString("en-US", {timeZone: "UTC"});'))
    .toMatchObject({ ok: true, value: "Invalid Date" })
})

test("format options support styles, fractional seconds and object coercion", async () => {
  const instant = "2026-07-15T02:30:12.345Z"
  const result = await execute(`
    const date = new Date(${JSON.stringify(instant)});
    return [
      date.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "long" }),
      date.toLocaleTimeString("en-US", { timeZone: "UTC", hour12: false, fractionalSecondDigits: 3 }),
      date.toLocaleString("en-US", { timeZone: { toString() { return "America/Los_Angeles"; } } })
    ];
  `)
  const date = new Date(instant)
  expect(result).toMatchObject({ ok: true, value: [
    date.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "long" }),
    date.toLocaleTimeString("en-US", { timeZone: "UTC", hour12: false, fractionalSecondDigits: 3 }),
    date.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }),
  ] })
})

test("locale methods do not provide host object access", async () => {
  expect(await execute(`
    const text = new Date().toLocaleString("en-US", {timeZone: "UTC"});
    return [typeof text, typeof process, typeof require, typeof text.constructor.constructor];
  `)).toMatchObject({ ok: true, value: ["string", "undefined", "undefined", "function"] })
  const escape = await execute('return new Date().toLocaleString().constructor.constructor("return process")();')
  expect(escape.ok).toBe(false)
})
