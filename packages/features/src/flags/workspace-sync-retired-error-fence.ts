import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Workspace sync: keep healthy replacement connections",
  description: "Keeps a replacement workspace connection running when a previous connection finishes closing with an error.",
  category: "experience",
  added: "2026-11-28",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/workspace-sync-retired-error-fence/README.md",
  deployments: everywhere,
  default: false,
})
