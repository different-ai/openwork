import { automationDetailSchema, automationListSchema, automationRunReceiptSchema, automationRunSchema } from "@openwork/types/automations"
import { z } from "zod"

import type { DenClient } from "@/app/lib/den"
import type { OpenworkServerClient } from "@/app/lib/openwork-server"

export type AutomationsClient = Pick<DenClient,
  | "listAutomations"
  | "getAutomation"
  | "createAutomation"
  | "updateAutomation"
  | "activateAutomation"
  | "deactivateAutomation"
  | "archiveAutomation"
  | "runAutomationNow"
  | "listAutomationRuns"
  | "getAutomationRun"
  | "cancelAutomationRun"
>

export const LOCAL_AUTOMATIONS_OWNER = "local"

const runListSchema = z.object({ items: z.array(automationRunSchema), nextCursor: z.string().nullable() })

export function localAutomationsQueryRoot(server: Pick<OpenworkServerClient, "baseUrl"> | null) {
  return [LOCAL_AUTOMATIONS_OWNER, "automations", server?.baseUrl ?? null] as const
}

export function createLocalAutomationsClient(server: Pick<OpenworkServerClient, "requestLocalAutomations">): AutomationsClient {
  const request = server.requestLocalAutomations
  const automation = (id: string) => `/local-automations/${encodeURIComponent(id)}`
  const run = (id: string) => `/local-automation-runs/${encodeURIComponent(id)}`
  const detail = async (path: string, options?: Parameters<typeof request>[1]) => automationDetailSchema.parse(await request(path, options))
  return {
    listAutomations: async () => automationListSchema.parse(await request("/local-automations")),
    getAutomation: (_owner, id) => detail(automation(id)),
    createAutomation: (_owner, input) => detail("/local-automations", { method: "POST", body: input }),
    updateAutomation: (_owner, id, input) => detail(automation(id), { method: "PATCH", body: input }),
    activateAutomation: (_owner, id) => detail(`${automation(id)}/activate`, { method: "POST" }),
    deactivateAutomation: (_owner, id) => detail(`${automation(id)}/deactivate`, { method: "POST" }),
    archiveAutomation: (_owner, id) => detail(automation(id), { method: "DELETE" }),
    runAutomationNow: async (_owner, id) => automationRunSchema.parse(await request(`${automation(id)}/run`, { method: "POST" })),
    listAutomationRuns: async (_owner, id) => runListSchema.parse(await request(`${automation(id)}/runs`)),
    getAutomationRun: async (_owner, id) => automationRunReceiptSchema.parse(await request(run(id))),
    cancelAutomationRun: async (_owner, id) => automationRunSchema.parse(await request(`${run(id)}/cancel`, { method: "POST" })),
  }
}
