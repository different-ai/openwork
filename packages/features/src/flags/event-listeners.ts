import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Automations: run on an incoming event",
  description: "A member can create a named listener that runs one of their own Cloud Automations or agent routines once for each event. Events come signed from Stripe, GitHub or another service to the listener's own address, or from a connected app that offers events. The run belongs to the listener's owner, with the event attached as data. Off, listeners cannot be created, addresses reject every event and connected apps are not checked.",
  category: "automations",
  added: "2026-12-01",
  since: "2026-12",
  author: "benjaminshafii",
  docs: "docs/features/event-listeners/README.md",
  deployments: everywhere,
  graduatedOn: ["cloud"],
  default: false,
})
