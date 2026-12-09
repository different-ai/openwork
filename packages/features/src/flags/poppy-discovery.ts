import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Personal Agent Protocol discovery",
  description: "Personal agents can find OpenWork's MCP endpoint, sign-in service, and the permissions they can request.",
  category: "connect",
  added: "2026-12-09",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/poppy-discovery/README.md",
  deployments: ["cloud"],
  default: false,
})
