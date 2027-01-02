import { useRef, useState } from "react"
import { MemberLink, useLayoutProtection, type ClientExports, type PageProps } from "@openwork/ui/modules"
import { useWorkspace, usePresence } from "openwork:workspace"
import { Notebook } from "./notebook"
import { Access } from "./sharing"
import { style } from "./style"

function Meetings({ Button, close, items }: PageProps) {
  const pageRef = useRef<HTMLElement>(null)
  const [local, setLocal] = useState<string | null>(null)
  const selected = items ? items.target?.workspaceId ?? null : local
  function select(workspaceId: string | null) {
    if (items) items.open(workspaceId ? { workspaceId } : null)
    else setLocal(workspaceId)
  }
  const [title, setTitle] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const space = useWorkspace(selected)
  const people = usePresence(space, { includeIdle: true })
  const online = people.filter(person => !person.idle)
  const returning = space.connection?.state === "recovering" || space.connection?.state === "reconnecting"
  const outdated = space.connection?.state === "update-required"
  useLayoutProtection(busy || !!title)
  async function create() {
    setBusy(true)
    setError("")
    try {
      select(await space.create(title.trim()))
      setTitle("")
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t create the meeting.")
    } finally { setBusy(false) }
  }

  function leave(next: () => void) {
    if (busy) return
    const dirty = title || pageRef.current?.querySelector('[data-unsaved="true"]')
    if (!dirty || window.confirm("Discard your unsaved draft?")) next()
  }
  const page = { space, Button, items }
  return <article ref={pageRef} className="ow-meet stack">
    <style>{style}</style>
    <div className="line split">
      {selected ? <Button label="All meetings" onClick={() => leave(() => select(null))}>All meetings</Button> : <h1>Meetings</h1>}
      <Button label="Back to chat" onClick={() => leave(close)}>Back to chat</Button>
    </div>
    {space.status === "loading" && <p role="status">Opening meetings…</p>}
    {space.status === "revoked" && <p role="alert">Access ended. Ask the meeting owner to share it again.</p>}
    {space.status === "offline" && <p role="alert">{outdated
      ? "Meetings has an update. Copy anything you haven’t saved, then choose Update."
      : "Checking access again. Shared content is hidden until you reconnect."}</p>}
    {!selected && space.status === "ready" && <>
      {space.canCreate && <div className="line pad">
        <input aria-label="Meeting name" maxLength={100} disabled={busy} placeholder="Meeting name" value={title}
          onChange={event => setTitle(event.target.value)} />
        <Button label="New meeting" disabled={busy || !title.trim()} onClick={() => void create()}>New meeting</Button>
      </div>}
      {error && <p role="alert">{error}</p>}
      {!space.spaces.length && <p className="quiet">{space.canCreate ? "Create a meeting or ask a teammate to share one." : "Ask a teammate to share a meeting."}</p>}
      {space.spaces.map(item => <div className="line split pad" key={item.id}>
        <div className="line"><h2>{item.name}</h2><span className="tag">{item.role}</span></div>
        <Button label={"Open " + item.name} disabled={busy} onClick={() => leave(() => { setTitle(""); select(item.id) })}>Open</Button>
      </div>)}
    </>}
    {space.current && <header className="stack">
      <h1>{space.current.name}</h1>
      {returning ? <span role="status" className="quiet">Reconnecting…</span> : <div className="line">
        <span className="tag">{space.current.role}</span>
        {items && <MemberLink key={space.current.id} items={items} Button={Button} label="Copy meeting link" target={() => space.reference()} />}
        {space.can(["people"], "read") && <span className="quiet live">{online.length} here</span>}
        {online.map(person => <span className="quiet" key={person.memberId}>{person.name}</span>)}
        {people.filter(person => person.idle).map(person =>
          <span className="quiet" key={person.memberId}>{person.name} · away</span>)}
      </div>}
    </header>}
    {selected && space.status !== "revoked" && <div key={selected} hidden={!space.current && !outdated}>
      {!outdated && <Access {...page} />}
      <Notebook {...page} />
    </div>}
  </article>
}

export const sidebar = { top: { label: "Meetings", href: "@meetings", icon: "notebook" } } satisfies ClientExports["sidebar"]
export const content = { "@meetings": { label: "Meetings", render: Meetings } } satisfies ClientExports["content"]
