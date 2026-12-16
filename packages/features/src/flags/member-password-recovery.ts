import { defineFeature } from "@openwork/features/define"

export default defineFeature({
  label: "Member password recovery",
  description: "Let authorized administrators copy a one-time password reset link for a member when outgoing email isn't configured.",
  category: "administration",
  added: "2026-12-15",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/member-password-recovery/README.md",
  deployments: ["self_hosted"],
  default: false,
})
