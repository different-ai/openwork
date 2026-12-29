import type { ClientFeatures } from "@openwork/ui/modules"
import { Visits } from "../../sales/Board"

export default {
  visits: { title: "Visit form and team shortcut",
    newSession: { label: "Ask the team", icon: "add" },
    sidebar: { label: "Log a visit", link: "visit", icon: "map", order: -10 },
    content: { visit: { label: "Log a visit", render: Visits } },
  },
} satisfies ClientFeatures
