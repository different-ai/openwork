import { useState } from "react"
import { useLayoutProtection, type ClientExports, type PageProps } from "@openwork/ui/modules"
import { useCollection, useWorkspace, WorkspaceSharing, type Workspace } from "openwork:workspace"
import { Editor } from "./editor.tsx"
import { isNote } from "./notes.ts"
import { field, notice, page, pageTitle, quiet, row } from "./style.ts"

function Access({ space }: { space: Workspace }) {
  if (space.status === "revoked") return <p role="alert" style={notice}>Access ended. Ask the owner to share this notebook.</p>
  if (space.status !== "offline") return null
  return <p role="status" style={quiet}>{space.connection?.state === "update-required"
    ? "An update is ready. Copy your unsaved note, then choose Update."
    : "Reconnecting. Notes are hidden until access is confirmed."}</p>
}

function Notebooks({ Button, open }: Pick<PageProps, "Button"> & { open(id: string): void }) {
  const space = useWorkspace()
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useLayoutProtection(busy || !!name)
  async function create() {
    if (busy || !name.trim()) return
    setBusy(true)
    setError("")
    try { open(await space.create(name.trim())) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t create the notebook.") }
    finally { setBusy(false) }
  }
  return <main style={page}>
    <h1 style={pageTitle}>Shared notes</h1>
    <Access space={space} />
    {error && <p role="alert" style={notice}>{error}</p>}
    {space.canCreate && <form onSubmit={event => { event.preventDefault(); void create() }} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <input aria-label="Notebook name" placeholder="Notebook name" maxLength={100} style={{ ...field, flex: "1 1 200px", width: "auto" }}
        disabled={busy} value={name} onChange={event => setName(event.target.value)} />
      <Button label="New notebook" disabled={busy || !name.trim()} onClick={() => void create()}>New notebook</Button>
    </form>}
    {space.spaces.map(entry => <div key={entry.id} style={{ ...row, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      {entry.name}
      <Button label={"Open " + entry.name} disabled={busy} onClick={() => open(entry.id)}>Open</Button>
    </div>)}
    {space.status === "ready" && !space.spaces.length && !space.canCreate && <p style={quiet}>Ask a teammate to share a notebook.</p>}
  </main>
}

function Notebook({ id, Button, close }: Pick<PageProps, "Button" | "close"> & { id: string }) {
  const space = useWorkspace(id)
  const notes = useCollection(space, "notes", isNote)
  const [draft, setDraft] = useState("")
  const unsaved = !!draft && space.status !== "revoked"
  useLayoutProtection(unsaved)
  function leave() {
    if (!unsaved || window.confirm("Discard the unsaved note?")) close()
  }
  return <main style={page}>
    <h1 style={pageTitle}>{space.current?.name ?? "Shared notes"}</h1>
    <div><Button label="All notebooks" onClick={leave}>All notebooks</Button></div>
    <Access space={space} />
    {space.canShare && <WorkspaceSharing space={space} noun="notebook"
      items={notes.rows.map(item => ({ id: item.id, label: item.data.text.slice(0, 80) }))} />}
    {space.status !== "revoked" && <Editor Button={Button} ready={!!space.current} rows={notes.rows} rejected={notes.rejected}
      draft={draft} setDraft={setDraft} save={space.can(notes.path, "create") ? notes.create : undefined} />}
  </main>
}

function Notes({ Button }: PageProps) {
  const [id, setId] = useState<string | null>(null)
  return id ? <Notebook key={id} id={id} Button={Button} close={() => setId(null)} /> : <Notebooks Button={Button} open={setId} />
}

export const sidebar = { top: { label: "Shared notes", href: "@notes", icon: "notebook" } } satisfies ClientExports["sidebar"]
export const content = { "@notes": { label: "Shared notes", render: Notes } } satisfies ClientExports["content"]
