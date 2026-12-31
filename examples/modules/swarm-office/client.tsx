import { useState } from "react"
import type { ClientExports, PageProps } from "@openwork/ui/modules"

const briefs = [
  { requestId: "interviews", title: "Interview guide", prompt: "Draft five questions for a first conversation with a video editor about their workflow." },
  { requestId: "launch", title: "Launch checklist", prompt: "Make a short checklist for publishing a product walkthrough. Start with audio and captions." },
]

function Assignment({ brief, sessions, Button }: Pick<PageProps, "sessions" | "Button"> & { brief: typeof briefs[number] }) {
  const key = `swarm-office:${sessions?.storageKey}:${brief.requestId}`
  const [ref, save] = useState(() => localStorage.getItem(key))
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState("")
  async function visit() {
    if (!sessions || busy) return
    setBusy(true)
    fail("")
    try {
      const chat = ref ?? (await sessions.create(brief)).ref
      save(chat)
      localStorage.setItem(key, chat)
      await sessions.open(chat)
    } catch (cause) {
      fail(cause instanceof Error ? cause.message : "Couldn’t open this chat.")
    } finally { setBusy(false) }
  }
  const label = ref ? "Open chat" : "Start chat"
  return <section style={{ borderTop: "1px solid currentColor", paddingBlock: 20 }}>
    <h2 style={{ fontWeight: 600 }}>{brief.title}</h2>
    <p style={{ marginBlock: 12 }}>{brief.prompt}</p>
    <Button label={`${label}: ${brief.title}`} disabled={!sessions || busy} onClick={() => void visit()}>{label}</Button>
    {error && <p role="status">{error}</p>}
  </section>
}

function Office({ sessions, Button }: PageProps) {
  return <article style={{ maxWidth: 640, margin: "auto", padding: 32 }}>
    <h1 style={{ fontSize: 22, fontWeight: 600, marginBottom: 20 }}>Swarm Office</h1>
    {!sessions && <p>Install this release in OpenWork to start Cloud chats.</p>}
    {briefs.map(brief => <Assignment key={brief.requestId} {...{ brief, sessions, Button }} />)}
  </article>
}

export const sidebar = { top: { label: "Swarm Office", href: "@office", icon: "notebook" } } satisfies ClientExports["sidebar"]
export const content = { "@office": { label: "Swarm Office", render: Office } } satisfies ClientExports["content"]
