import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  blank: {
    title: "Test missing layout slots",
    ui: { app: { layout: { render: () => null } } },
  },
} satisfies ClientFeatures
