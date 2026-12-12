import { KeyRound, Lock } from "lucide-react"
import type { PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { desktopBridge } from "@/app/lib/desktop"
import { Button } from "@/components/ui/button"
import { usePrivateValueAction, usePrivateValueChat } from "./private-value-chat"
import { revealHidden } from "./private-value-why"

const actionLabels = { stop: "Stop allowing", ask_next_time: "Ask me next time", request_access: "Request access", undo: "Undo" }
const results = { stopped: "Stopped. You will be asked next time.", asking: "You will be asked next time.", requested: "Access requested." }
const verbs = { run: "run", send: "send a request to", fill: "fill a field on" }
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })

function ReceiptRow({ sessionId, receipt }: { sessionId: string; receipt: PrivateValueReceipt }) {
  const update = usePrivateValueAction(sessionId, (action: keyof typeof actionLabels) => desktopBridge.computerPrivateValueReceiptAction(sessionId, receipt.id, action))
  const action = receipt.done ? receipt.done === "requested" ? "undo" : null : receipt.offer
  const used = receipt.state === "used" || receipt.state === "approved"
  const Icon = receipt.state === "blocked" ? Lock : KeyRound
  const names = receipt.secrets.length > 2 ? `${receipt.secrets.length} private values` : <code>{revealHidden(receipt.secrets.join(" and ")).parts}</code>
  return <li data-testid="session-private-value-receipt" data-state={receipt.state} className="group/receipt flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 py-1 text-xs leading-5 text-dls-secondary">
    <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 wrap-anywhere">
      <span className="text-dls-text">{used ? <>Used {names} to {verbs[receipt.action]} <code>{revealHidden(receipt.place).parts}</code></> : <>{names} {receipt.secrets.length === 1 ? "was" : "were"} not used</>}{receipt.failed && " (it did not finish)"}</span>
      <span>{revealHidden(receipt.decided).parts}</span>
      {receipt.done && <span role="status">{results[receipt.done]}</span>}
    </div>
    {action && <Button size="xs" type="button" variant="ghost" data-testid="session-private-value-receipt-action" disabled={update.isPending} className={action === "request_access" || action === "undo" ? undefined : "opacity-0 group-hover/receipt:opacity-100 group-focus-within/receipt:opacity-100 pointer-coarse:opacity-100"} onClick={() => update.mutate(action)}>{actionLabels[action]}</Button>}
    <time className="shrink-0 tabular-nums" dateTime={new Date(receipt.at).toISOString()}>{clock.format(receipt.at)}</time>
    {update.isError && <p role="alert" className="basis-full pl-5 text-red-11">That wasn't saved.</p>}
  </li>
}

export function PrivateValueReceipts({ sessionId }: { sessionId: string }) {
  const { data } = usePrivateValueChat(sessionId)
  if (!data?.enabled || !data.receipts.length) return null
  const groups: PrivateValueReceipt[][] = []
  for (const receipt of data.receipts) {
    const group = groups.at(-1)
    const prev = group?.at(-1)
    if (group && prev && !prev.done && !receipt.done && (receipt.state === "used" || receipt.state === "approved") &&
      prev.state === receipt.state && prev.action === receipt.action && prev.place === receipt.place &&
      prev.failed === receipt.failed && prev.approval === receipt.approval && prev.decided === receipt.decided && prev.offer === receipt.offer &&
      prev.automatic === receipt.automatic && prev.by.layer === receipt.by.layer && prev.by.name === receipt.by.name &&
      prev.secrets.length === receipt.secrets.length && prev.secrets.every((key, i) => key === receipt.secrets[i])) {
      group.push(receipt)
    } else groups.push([receipt])
  }
  const row = (receipt: PrivateValueReceipt) => <ReceiptRow key={receipt.id} sessionId={sessionId} receipt={receipt} />
  return <ul data-testid="session-private-value-receipts" aria-label="Private value activity" className="min-w-0 space-y-0.5">
    {groups.map((group) => {
      const [latest, ...earlier] = group.toSorted((a, b) => b.at - a.at)
      if (!latest) return null
      if (!earlier.length) return row(latest)
      return <li key={group[0]?.id}>
        <ul>{row(latest)}</ul>
        <details className="ps-5 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer hover:text-foreground">{earlier.length} earlier {earlier.length === 1 ? "use" : "uses"}</summary>
          <ul>{earlier.map(row)}</ul>
        </details>
      </li>
    })}
  </ul>
}
