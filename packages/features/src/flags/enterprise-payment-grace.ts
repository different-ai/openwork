import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Enterprise payment grace period",
  description: "Apply a contract's approved grace period before removing Enterprise features for a failed payment or cancellation.",
  category: "billing",
  added: "2026-12-15",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/enterprise-payment-grace/README.md",
  deployments: ["cloud"],
  default: false,
})
