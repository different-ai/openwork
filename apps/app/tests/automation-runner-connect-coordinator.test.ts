import { describe, expect, test } from "bun:test"
import { createAutomationRunnerConnectCoordinator } from "../src/react-app/domains/automations/automation-runner-connect-coordinator"

describe("createAutomationRunnerConnectCoordinator", () => {
  test("stops scheduling retries when connect reports unauthorized", async () => {
    const scheduled: number[] = []
    const coordinator = createAutomationRunnerConnectCoordinator({
      refreshMs: 30 * 60_000,
      disconnectedRetryMs: 5 * 60_000,
      schedule: (_cb, delayMs) => {
        scheduled.push(delayMs)
        return () => {}
      },
      connect: async () => "unauthorized",
    })

    await coordinator.request()
    await Promise.resolve()
    expect(scheduled).toEqual([])
    coordinator.dispose()
  })

  test("backs off credential rejections up to five minutes", () => {
    const scheduled: number[] = []
    const coordinator = createAutomationRunnerConnectCoordinator({
      refreshMs: 30 * 60_000,
      disconnectedRetryMs: 5 * 60_000,
      schedule: (_cb, delayMs) => {
        scheduled.push(delayMs)
        return () => {}
      },
      connect: async () => undefined,
    })

    for (let i = 0; i < 12; i++) {
      coordinator.credentialRejected()
    }
    expect(scheduled.length).toBeGreaterThan(0)
    expect(Math.max(...scheduled)).toBe(5 * 60_000)
    coordinator.dispose()
  })
})
