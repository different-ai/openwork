import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  resources: {
    title: "Team resources",
    ui: {
      dashboard: {
        docs: { label: "OpenWork guide", icon: "notebook" },
        feedback: { visible: false },
        navigation: {
          item: { after: [{
            id: "current",
            render: ({ selected }) => selected ? <span className="sr-only">Current section</span> : null,
          }] },
        },
      },
    },
  },
} satisfies ClientFeatures
