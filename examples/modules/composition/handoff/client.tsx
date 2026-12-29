import { useRef, useState } from "react"
import { useLayoutProtection, type ClientExports, type PageProps, type UIState } from "@openwork/ui/modules"
import { withRequest } from "@openwork/module-host/rpc"
import { downloadHandoff, readHandoff, saveHandoff, summarize } from "./server"
import styles from "./handoff.css"

type Note = Awaited<ReturnType<typeof readHandoff>>
const key = "current"

function Handoff({ Button, close, app }: PageProps) {
  const [saved, setSaved] = useState<Note>()
  const [text, setText] = useState("")
  const [summary, setSummary] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState("")
  const request = useRef<{ intent: string; requestId: string } | null>(null)
  const active = useRef<AbortSignal | null>(null)
  const running = useRef(false)
  const changed = saved !== undefined && saved.text !== text
  useLayoutProtection(changed || !!busy)
  function accept(note: Note) {
    setSaved(note)
    setText(note.text)
    setSummary("")
  }
  async function run(action: string, fn: (signal: AbortSignal, requestId: string) => Promise<void>) {
    const signal = active.current
    if (!signal || signal.aborted || running.current) return
    running.current = true
    setBusy(action)
    setError("")
    const intent = JSON.stringify([action, saved?.revision, text])
    if (request.current?.intent !== intent) request.current = { intent, requestId: crypto.randomUUID() }
    try {
      await fn(signal, request.current.requestId)
      if (!signal.aborted) request.current = null
    } catch {
      if (!signal.aborted) setError("Could not finish. Retry this action or reload the saved version to check for changes.")
    } finally {
      if (!signal.aborted) {
        running.current = false
        setBusy("")
      }
    }
  }
  function reload() {
    if (saved && changed && !window.confirm("Replace your edits with the saved handoff?")) return
    void run("Loading", async signal => accept(await withRequest(readHandoff, { signal })(key)))
  }
  const [attach] = useState(() => (_element: HTMLElement) => {
    const lifetime = new AbortController()
    active.current = lifetime.signal
    running.current = false
    reload()
    return () => lifetime.abort()
  })
  function save() {
    if (!saved) return
    void run("Saving", async (signal, requestId) => {
      accept(await withRequest(saveHandoff, { signal, requestId })(key, text, saved.revision))
    })
  }
  function generate() {
    if (!saved) return
    void run("Summarizing", async (signal, requestId) => {
      const result = await withRequest(summarize, { signal, requestId })(key, saved.revision)
      if (result.revision !== saved?.revision) throw new Error("Reload this note.")
      setSummary(result.summary + (result.cents ? " · " + result.cents + " test cent" : ""))
    })
  }
  function download() {
    void run("Preparing text", async signal => {
      const file = await withRequest(downloadHandoff, { signal })(key)
      if (file.revision !== saved?.revision) throw new Error("Reload this note.")
      const link = document.createElement("a")
      link.href = URL.createObjectURL(new Blob([file.text], { type: "text/plain" }))
      link.download = "handoff.txt"
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    })
  }
  const ready = !!saved?.revision && !changed && !busy
  return <article ref={attach} className="ow-handoff">
    <style>{styles}</style>
    <header>
      <span>{app.name}{saved && " / " + saved.member}</span>
      <Button label="Back to chat" disabled={!!busy} onClick={() => {
        if (!saved || !changed || window.confirm("Discard unsaved edits?")) close()
      }}>Back to chat</Button>
    </header>
    <h1>Shift handoff</h1>
    <p>Save a note here and pick it up in either sales app.</p>
    <label htmlFor="handoff-text">What should the next shift know?</label>
    <textarea id="handoff-text" maxLength={4000} placeholder="Delivery is booked for Tuesday. Call the site manager before arrival."
      value={text} disabled={!saved || !!busy} onChange={event => { setText(event.target.value); setSummary("") }} />
    <header>
      <div>
        <Button label="Save handoff" onClick={save} disabled={!saved || !text.trim() || !!busy || !changed}>Save handoff</Button>
        <Button label="Reload saved" onClick={reload} disabled={!!busy}>Reload saved</Button>
      </div>
      <span role="status">{busy || (saved && (changed ? "Unsaved changes" : saved.revision ? "Saved version " + saved.revision : "New note"))}</span>
    </header>
    {error && <p role="alert">{error}</p>}
    <section>
      <h2>Saved note</h2>
      <p>Summarizing sends this saved note to the configured model. Gateway usage may be billed to your account.</p>
      {summary && <blockquote>{summary}</blockquote>}
      <div>
        <Button label="Summarize" disabled={!ready} onClick={generate}>Summarize</Button>
        <Button label="Download text" disabled={!ready} onClick={download}>Download text</Button>
      </div>
    </section>
  </article>
}

export function sidebar({ user }: UIState) {
  return user.can(readHandoff)
    ? { top: { label: "Shift handoff", href: "@note", icon: "notebook" } } as const
    : null
}
export const content = { "@note": { label: "Shift handoff", render: Handoff } } satisfies ClientExports["content"]
