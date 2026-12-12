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
  return <li data-testid="session-private-value-receipt" data-state={receipt.state} className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2 py-1 text-xs leading-5 text-muted-foreground">
    <Icon aria-hidden="true" className="mt-0.5 size-4" strokeWidth={1.5} />
    <span className="wrap-anywhere text-sm text-foreground">{used ? <>Used {names} to {verbs[receipt.action]} <code>{revealHidden(receipt.place).parts}</code></> : <>{names} {receipt.secrets.length === 1 ? "was" : "were"} not used</>}{receipt.failed && " (it did not finish)"}</span>
    <time className="whitespace-nowrap tabular-nums" dateTime={new Date(receipt.at).toISOString()}>{clock.format(receipt.at)}</time>
    <div className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 wrap-anywhere">
      <span>{revealHidden(receipt.decided).parts}</span>
      {receipt.done && <span role="status">{results[receipt.done]}</span>}
      {action && <Button size="xs" type="button" variant="ghost" data-testid="session-private-value-receipt-action" disabled={update.isPending} className="h-5 px-1" onClick={() => update.mutate(action)}>{actionLabels[action]}</Button>}
      {update.isError && <p role="alert" className="basis-full text-red-11">That wasn't saved.</p>}
    </div>
  </li>
}

export function PrivateValueReceipts({ sessionId }: { sessionId: string }) {
  const { data } = usePrivateValueChat(sessionId)
  if (!data?.enabled || !data.receipts.length) return null
  return <PrivateValueReceiptList sessionId={sessionId} receipts={data.receipts} />
}

export function PrivateValueReceiptList({ sessionId, receipts }: { sessionId: string; receipts: readonly PrivateValueReceipt[] }) {
  const groups: PrivateValueReceipt[][] = []
  for (const receipt of receipts) {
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
  return <ul data-testid="session-private-value-receipts" aria-label="Private value activity" className="mx-auto w-full min-w-0 max-w-3xl space-y-1 px-2 md:px-10">
    {groups.map((group) => {
      const [latest, ...earlier] = group.toSorted((a, b) => b.at - a.at)
      if (!latest) return null
      if (!earlier.length) return row(latest)
      return <li key={group[0]?.id}>
        <ul>{row(latest)}</ul>
        <details className="text-xs text-muted-foreground">
          <summary className="ms-6 w-fit cursor-pointer hover:text-foreground">{earlier.length} earlier {earlier.length === 1 ? "use" : "uses"}</summary>
          <ul>{earlier.map(row)}</ul>
        </details>
      </li>
    })}
  </ul>
}
