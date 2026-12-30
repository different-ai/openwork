import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  tools: {
    title: "Workspace links",
    ui: {
      sidebar: {
        navigation: { library: { label: "Team library" } },
        top: [
          { id: "providers", label: "AI providers", href: "/settings/ai", order: 10 },
          { id: "shortcuts", label: "Keyboard shortcuts", href: "/settings/shortcuts", order: 20,
            when: ({ recording }) => !recording },
        ],
      },
    },
  },
  quota: {
    title: "Provider quota",
    ui: {
      settings: {
        providers: {
          row: {
            usage: {
              after: [{ id: "remaining", render: ({ quota }) => quota ?? null }],
            },
          },
        },
      },
    },
  },
  send: {
    title: "Message label",
    ui: { composer: { submit: { label: "Send message" } } },
  },
} satisfies ClientFeatures
