import { useState } from "react"
import { PublicPart } from "@openwork/ui/modules"
import type { PageProps, WorkspaceItem } from "./contract"

type Props = Pick<PageProps, "Button" | "items"> & {
  label: string
  target(): WorkspaceItem
}

export function MemberLink({ Button, items, label, target }: Props) {
  const [link, show] = useState<{ url: string; copied: boolean }>()
  const [busy, wait] = useState(false)
  const [error, report] = useState("")
  if (!items) return null
  async function copy() {
    if (busy || !items) return
    wait(true)
    report("")
    show(undefined)
    try {
      const url = await items.url(target())
      try {
        await navigator.clipboard.writeText(url)
        show({ url, copied: true })
      } catch {
        show({ url, copied: false })
      }
    } catch (cause) {
      report(cause instanceof Error ? cause.message : "Couldn’t get a member link.")
    } finally { wait(false) }
  }
  return <>
    <PublicPart path="app.extensions.memberLink.copy" value={{
      label: link?.copied ? "Copied" : "Copy link", title: "For members with access", disabled: busy, copied: !!link?.copied, invoke: () => void copy(),
    }}>
      {part => <Button label={label} title={part.title} busy={busy} disabled={busy} onClick={part.invoke}>{part.label}</Button>}
    </PublicPart>
    {error && <span role="alert">{error}</span>}
    {link && <span role="status">
      <PublicPart path="app.extensions.memberLink.open" value={{ label: "Open member link" }}>
        {part => <a href={link.url} target="_blank" rel="noopener noreferrer">{part.label}</a>}
      </PublicPart> · Access stays the same.
      {!link.copied && <PublicPart path="app.extensions.memberLink.manual" value={{ label: "Member link" }}>
        {part => <input readOnly aria-label={part.label} value={link.url} onFocus={event => event.target.select()} />}
      </PublicPart>}
    </span>}
  </>
}
