import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Gateway IP notifications",
  description: "Let organization admins manage who gets email about changes to Cloud AI Gateway outbound addresses.",
  category: "models",
  added: "2026-12-14",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/gateway-ip-notifications/README.md",
  deployments: ["cloud"],
  default: false,
})
