import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Desktop: reliable provider sign-in status checks",
  description: "Waits for the current connection status check to finish before starting another, so slow checks can still show when sign-in finishes.",
  category: "models",
  added: "2026-11-28",
  since: "2026-11",
  author: "benjaminshafii",
  docs: "docs/features/provider-oauth-poll-single-flight/README.md",
  deployments: everywhere,
  default: false,
})
