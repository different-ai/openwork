import { useRef, useState } from "react"
import { useWorkspace, useCollection, WorkspaceSharing } from "openwork:workspace"
import { isNote } from "./notes.ts"
import { Editor } from "./editor.tsx"

function Notes() {
  const page = useRef<HTMLElement>(null)
  const [id, open] = useState<string | null>(null)
  const [name, rename] = useState("")
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  const space = useWorkspace(id)
  const notes = useCollection(space, "notes", isNote)
  const outdated = space.connection?.state === "update-required"
  async function create() {
    if (busy || !name.trim()) return
    wait(true)
    report("")
    try {
      open(await space.create(name.trim()))
      rename("")
    }
    catch (cause) { report(cause instanceof Error ? cause.message : "Couldn’t create the notebook.") }
    finally { wait(false) }
  }
  function back() {
    if (page.current?.querySelector('[data-unsaved="true"]') && !window.confirm("Discard the unsaved note?")) return
    open(null)
  }
  return <main ref={page} style={{ maxWidth: 640, margin: "0 auto", padding: 24, display: "grid", gap: 20 }}>
    <h1 style={{ fontSize: 22, fontWeight: 600, overflowWrap: "anywhere" }}>{space.current?.name ?? "Shared notes"}</h1>
    {id && <button style={{ justifySelf: "start", textDecoration: "underline" }} onClick={back}>All notebooks</button>}
    {space.status === "offline" && <p role="status">{outdated
      ? "An update is ready. Copy your unsaved note, then choose Update."
      : "Reconnecting. Notes are hidden until access is confirmed."}</p>}
    {space.status === "revoked" && <p role="alert">Access ended. Ask the owner to share this notebook.</p>}
    {error && <p role="alert">{error}</p>}
    {!id && space.status === "ready" && <>
      {space.canCreate && <form onSubmit={event => { event.preventDefault(); void create() }}
        style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <input aria-label="Notebook name" placeholder="Notebook name" maxLength={100} required
          style={{ flex: 1, border: "1px solid #8888", borderRadius: 10, padding: 10 }} disabled={busy}
          value={name} onChange={event => rename(event.target.value)} />
        <button type="submit" disabled={busy || !name.trim()}
          style={{ padding: 10, fontWeight: 500, opacity: busy || !name.trim() ? 0.6 : 1 }}>New notebook</button>
      </form>}
      {space.spaces.map(entry => <button key={entry.id} disabled={busy} onClick={() => open(entry.id)}
        style={{ textAlign: "left", borderBottom: "1px solid #8885", paddingBlock: 10, overflowWrap: "anywhere" }}>{entry.name}</button>)}
      {!space.spaces.length && !space.canCreate && <p>Ask a teammate to share a notebook.</p>}
    </>}
    {space.canShare && <WorkspaceSharing space={space} noun="notebook"
      items={notes.rows.map(row => ({ id: row.id, label: row.data.text.slice(0, 80) }))} />}
    {id && space.status !== "revoked" && <Editor key={id} ready={!!space.current} rows={notes.rows} rejected={notes.rejected}
      save={space.can(notes.path, "create") ? notes.create : undefined} />}
  </main>
}

export const sidebar = { top: { label: "Shared notes", href: "@notes", icon: "notebook" } }
export const content = { "@notes": { label: "Shared notes", render: Notes } }
