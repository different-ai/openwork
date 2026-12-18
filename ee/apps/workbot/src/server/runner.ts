import { createHeadlessRunnerClient, type HeadlessRunnerDeps } from "@openwork-ee/headless-protocol"
import { WorkbotTurnAccessError } from "./den.js"

type WorkbotRunnerDeps = Omit<HeadlessRunnerDeps, "modelAccess" | "modelAccessRequired"> & {
  gatewayModels: boolean
  modelFromRunToken?: boolean
}

export function createWorkbotRunnerClient({ gatewayModels, modelFromRunToken, mintToken, ...deps }: WorkbotRunnerDeps) {
  return createHeadlessRunnerClient({
    ...deps,
    modelAccessRequired: () => gatewayModels,
    async mintToken(input) {
      const issued = await mintToken(input)
      if (gatewayModels && modelFromRunToken) {
        if (!issued.modelAccess || (!input.model && !issued.model) || (input.model && issued.model && input.model !== issued.model)) {
          throw new WorkbotTurnAccessError("model_access_unavailable", 503)
        }
      }
      return issued
    },
  })
}
