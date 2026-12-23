import { defineFeature, everywhere } from "@openwork/features/define"

export default defineFeature({
  label: "Automations: fewer calendar checks",
  description: "Before-and-after-meeting Automations read Google Calendar every 30 minutes in the day and every 4 hours overnight instead of every 5 minutes, and read it again just before a run. A meeting added at the last minute can take up to 30 minutes to be noticed.",
  category: "automations",
  added: "2026-12-21",
  since: "2026-12",
  author: "reachjalil",
  docs: "docs/features/calendar-trigger-smart-checks/README.md",
  deployments: everywhere,
  default: false,
})
