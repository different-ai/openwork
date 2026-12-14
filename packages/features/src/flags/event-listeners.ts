import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Automations: run on an incoming event",
  description: "A member can create a named listener that gives one of their own Cloud Automations or agent routines a signed web address. When Stripe, GitHub or another service posts a signed event there, the Automation runs once for that event as its owner, with the event attached as data. Off, listeners cannot be created and the address rejects every event.",
  category: "automations",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/event-listeners/README.md",
  deployments: everywhere,
  default: false,
})
