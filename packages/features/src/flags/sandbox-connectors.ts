import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Connectors with Force OpenWork Sandbox",
  description: "Keep skills and the connectors a person picks available while Force OpenWork Sandbox is on. Commands and files stay in the sandbox.",
  category: "computerUse",
  added: "2026-12-28",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/sandbox-connectors/README.md",
  deployments: everywhere,
  default: false,
})
