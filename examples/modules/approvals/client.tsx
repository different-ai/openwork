import { useState } from "react"
import { useLayoutProtection, type ClientExports, type PageProps } from "@openwork/ui/modules"
import { useWorkspace, useCollection, type Collection, type Fields } from "openwork:workspace"

type Request = { title: string; status: "pending" | "approved" | "declined" }
const accepts = (value: Fields): value is Request => typeof value.title === "string" &&
  (value.status === "pending" || value.status === "approved" || value.status === "declined")
const team = ["teams", "design"]
const styles = `
  .ow-approvals { margin:auto; max-width:760px; color:var(--foreground); padding:clamp(16px,5vw,56px); font-size:14px; overflow-wrap:anywhere }
  .ow-approvals, .ow-approvals section { display:grid; align-content:start; gap:18px; min-width:0 }
  .ow-approvals h1 { font-size:24px; font-weight:600; letter-spacing:-.03em }
  .ow-approvals h2 { font-weight:600; font-size:15px }
  .ow-approvals :is(h1,h2,p) { margin:0 }
  .ow-approvals :is(section,article) { border-top:1px solid var(--border); padding-top:16px }
  .ow-approvals :is(header,article,div) { display:flex; align-items:center; flex-wrap:wrap; min-width:0; gap:10px }
  .ow-approvals :is(header,article) { justify-content:space-between }
  .ow-approvals :is(input,select) { max-width:100%; min-width:0; color:inherit; background:var(--background); border:1px solid var(--border); border-radius:8px; padding:8px 10px; font:inherit }
  .ow-approvals input { flex:1 1 200px }
  .ow-approvals small { color:var(--muted-foreground); font-size:13px }
  .ow-approvals [role=alert] { padding:12px; background:var(--muted); border-radius:10px }
`

function Approvals({ Button, close }: PageProps) {
  const [id, select] = useState<string | null>(null)
  const [title, change] = useState("")
  const [email, address] = useState("")
  const [review, setReview] = useState(true)
  const [busy, working] = useState(false)
  const [error, report] = useState("")
  const space = useWorkspace(id)
  const requests = useCollection(space, "requests", accepts, team)
  const costs = useCollection(space, "costs", accepts, team)
  const outdated = space.connection?.state === "update-required"
  useLayoutProtection(busy || !!title || !!email)

  async function run(job: () => Promise<void>) {
    if (busy) return
    working(true)
    report("")
    try { await job() }
    catch (e) { report(e instanceof Error ? e.message : "Check the latest decision before trying again.") }
    finally { working(false) }
  }
  function leave(go: () => void) {
    if (busy || (title || email) && !window.confirm("Discard your unsaved draft?")) return
    change("")
    address("")
    report("")
    go()
  }
  async function add(list: Collection<Request>) {
    await list.create({ title: title.trim(), status: "pending" })
    change("")
  }
  async function share() {
    await space.share(email.trim(), { resources: [{ path: requests.path, access: review ? ["read", "update"] : "viewer" }] })
    address("")
  }
  function list(label: string, data: Collection<Request>) {
    if (!space.can(data.path, "read") && !data.rows.length) return null
    return <section>
      <h2>{label} · {data.rows.length}</h2>
      {data.rejected > 0 && <p role="alert">Some requests require a newer version.</p>}
      {!data.rows.length && <small>No requests yet.</small>}
      {data.rows.map(item => <article key={item.id}>
        <div><strong>{item.data.title}</strong><small>{item.data.status}</small></div>
        {item.data.status === "pending" && space.can(item.path, "update") && <div>
          <Button label={"Decline " + item.data.title} disabled={busy}
            onClick={() => void run(() => data.update(item, { ...item.data, status: "declined" }))}>Decline</Button>
          <Button label={"Approve " + item.data.title} disabled={busy}
            onClick={() => void run(() => data.update(item, { ...item.data, status: "approved" }))}>Approve</Button>
        </div>}
      </article>)}
    </section>
  }

  return <article className="ow-approvals">
    <style>{styles}</style>
    <header>
      <h1>{space.current?.name ?? "Approvals"}</h1>
      {id ? <Button label="All boards" onClick={() => leave(() => select(null))}>All boards</Button>
        : <Button label="Back to chat" onClick={() => leave(close)}>Back to chat</Button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {space.status === "offline" && <p role="status">{outdated
      ? "Approvals has an update. Copy anything you haven't saved, then choose Update."
      : "Reconnecting. Your draft will be here when access is confirmed."}</p>}
    {outdated && title && <input aria-label="Unsaved request" readOnly value={title} />}
    {space.status === "revoked" && <p role="alert">You no longer have access to this board.</p>}
    {space.status === "loading" && <p role="status">Opening approvals…</p>}
    {space.status === "ready" && !id && <>
      {space.canCreate && <div>
        <input aria-label="Board name" placeholder="Board name" maxLength={100} value={title} disabled={busy} onChange={e => change(e.target.value)} />
        <Button label="New board" disabled={busy || !title.trim()} onClick={() => void run(async () => {
          select(await space.create(title.trim()))
          change("")
        })}>New board</Button>
      </div>}
      {!space.spaces.length && <small>Create a board or ask an owner to share one.</small>}
      {space.spaces.map(board => <article key={board.id}>
        <strong>{board.name}</strong>
        <Button label={"Open " + board.name} onClick={() => leave(() => select(board.id))}>Open</Button>
      </article>)}
    </>}
    {space.current && <>
      {space.can(requests.path, "create") && <div>
        <input aria-label="Request title" placeholder="Request title" value={title} maxLength={160} disabled={busy} onChange={e => change(e.target.value)} />
        <Button label="Add request" disabled={busy || !title.trim()} onClick={() => void run(() => add(requests))}>Add request</Button>
        {space.can(costs.path, "create") && <Button label="Add private cost" disabled={busy || !title.trim()}
          onClick={() => void run(() => add(costs))}>Add private cost</Button>}
      </div>}
      {list("Design requests", requests)}
      {list("Private costs", costs)}
      {space.canShare && <section>
        <h2>Share design requests</h2>
        <small>Private costs stay with the owner.</small>
        <div>
          <input type="email" aria-label="Member email" placeholder="Member email" value={email} disabled={busy} onChange={e => address(e.target.value)} />
          <select aria-label="Access" value={review ? "review" : "view"} onChange={e => setReview(e.target.value === "review")}>
            <option value="review">Reviewer</option><option value="view">View only</option>
          </select>
          <Button label="Share board" disabled={busy || !email.trim()} onClick={() => void run(share)}>Share</Button>
        </div>
        {space.members.filter(person => person.memberId !== space.memberId).map(person => <div key={person.memberId}>
          {person.name}
          <Button label={"Revoke " + person.name} disabled={busy} onClick={() => void run(() => space.revoke(person.memberId))}>Revoke</Button>
        </div>)}
      </section>}
    </>}
  </article>
}

export const sidebar = { top: { label: "Approvals", href: "@approvals" } } satisfies ClientExports["sidebar"]
export const content = { "@approvals": { label: "Approvals", render: Approvals } } satisfies ClientExports["content"]
