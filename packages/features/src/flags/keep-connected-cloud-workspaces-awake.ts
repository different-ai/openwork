import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "OpenWork Web: keep open workspaces running",
  description: "A member's cloud workspace is not stopped for being idle while their browser is connected to it. Without this, a workspace with no recent chat activity can be stopped while someone has it open.",
  category: "computerUse",
  added: "2026-11-24",
  since: "2026-11",
  author: "edahlseng",
  docs: "docs/features/keep-connected-cloud-workspaces-awake/README.md",
  deployments: everywhere,
  default: false,
})
