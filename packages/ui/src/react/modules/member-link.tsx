import { useState } from "react"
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
    <Button label={label} title="For members with access" busy={busy} disabled={busy} onClick={() => void copy()}>
      {link?.copied ? "Copied" : "Copy link"}
    </Button>
    {error && <span role="alert">{error}</span>}
    {link && <span role="status">
      <a href={link.url} target="_blank" rel="noopener noreferrer">Open member link</a> · Access stays the same.
      {!link.copied && <input readOnly aria-label="Member link" value={link.url} onFocus={event => event.target.select()} />}
    </span>}
  </>
}
