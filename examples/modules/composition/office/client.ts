import type { ClientFeatures } from "@openwork/ui/modules"
import { Visits } from "../sales/Board"

export default {
  desk: { title: "Visit reports",
    sidebar: { label: "Visit reports", link: "reports", icon: "notebook", order: -10 },
    content: { reports: { label: "Visit reports", render: Visits } },
  },
} satisfies ClientFeatures
