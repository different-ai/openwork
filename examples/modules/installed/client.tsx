import { useEffect, useState } from "react"
import { readBrief } from "openwork:backend"
import type { ClientExports, PageProps, UIState } from "@openwork/ui/modules"

type Brief = Awaited<ReturnType<typeof readBrief>>

function DailyBrief({ Button, close }: PageProps) {
  const [brief, setBrief] = useState<Brief>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFailed(false)
    void readBrief({}, { signal }).then(data => {
      if (!signal.aborted) setBrief(data)
    }, () => {
      if (!signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [attempt])

  return <article style={{ maxWidth: 640, margin: "0 auto", padding: "48px 24px" }}>
    <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <h1 style={{ fontSize: 20, fontWeight: 600, letterSpacing: "-0.02em" }}>{brief?.shift ?? "Assignments"}</h1>
      <Button label="Back to chat" onClick={close}>Back to chat</Button>
    </header>
    {failed ? <section role="alert">
      <p>Couldn’t load your assignments.</p>
      <Button label="Try again" onClick={() => setAttempt(value => value + 1)}>Try again</Button>
    </section> : !brief ? <p role="status">Loading your assignments…</p> : <>
      {!brief.assignments.length ? <p>No assignments for this shift.</p> : <ol style={{ marginTop: 24 }}>
        {brief.assignments.map(item => <li key={item.time} style={{
          display: "flex", gap: 24, padding: "16px 0", borderTop: "1px solid var(--border)",
        }}>
          <time style={{ fontVariantNumeric: "tabular-nums" }}>{item.time}</time>
          <div>
            <div style={{ fontWeight: 500 }}>{item.title}</div>
            <div style={{ color: "var(--muted-foreground)" }}>{item.location}</div>
          </div>
        </li>)}
      </ol>}
    </>}
  </article>
}

export function sidebar({ user }: UIState) {
  return user.can(readBrief)
    ? { top: { label: "Daily brief", href: "@today", icon: "notebook" } } as const
    : null
}
export const content = { "@today": { label: "Daily brief", render: DailyBrief } } satisfies ClientExports["content"]
