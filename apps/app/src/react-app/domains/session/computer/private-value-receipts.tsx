import type { PrivateValueReceipt } from "@openwork/types/desktop-ipc"
import { desktopBridge } from "@/app/lib/desktop"
import { Button } from "@/components/ui/button"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { usePrivateValueAction } from "./private-value-chat"
import { revealHidden } from "./private-value-why"
import { currentLocale } from "@/i18n"

const actionLabels = { stop: "Stop allowing", ask_next_time: "Ask me next time", request_access: "Request access", undo: "Undo" }
const results = { stopped: "Stopped. You will be asked next time.", asking: "You will be asked next time.", requested: "Access requested." }
const verbs = { run: "run", send: "send a request to", fill: "fill a field on" }
const clockTime = (at: number) => new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit" }).format(at)

function ReceiptRow({ sessionId, receipt }: { sessionId: string; receipt: PrivateValueReceipt }) {
  const update = usePrivateValueAction(sessionId, (action: keyof typeof actionLabels) => desktopBridge.computerPrivateValueReceiptAction(sessionId, receipt.id, action))
  const action = receipt.done ? receipt.done === "requested" ? "undo" : null : receipt.offer
  const used = receipt.state === "used" || receipt.state === "approved"
  const names = receipt.secrets.length > 2 ? `${receipt.secrets.length} private values` : revealHidden(receipt.secrets.join(" and ")).parts
  return <li data-testid="session-private-value-receipt" data-state={receipt.state} className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-sm leading-5 text-muted-foreground">
    <span className="wrap-anywhere">{used ? <>Used {names} to {verbs[receipt.action]} {revealHidden(receipt.place).parts}</> : <>{names} {receipt.secrets.length === 1 ? "was" : "were"} not used</>}{receipt.failed && " (it did not finish)"}</span>
    <time className="whitespace-nowrap tabular-nums" dateTime={new Date(receipt.at).toISOString()}>{clockTime(receipt.at)}</time>
    <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 wrap-anywhere">
      <span>{revealHidden(receipt.decided).parts}</span>
      {receipt.done && <span role="status">{results[receipt.done]}</span>}
      {action && <PublicPart key={action} path="computers.privateInputs.activity.response" value={{ disabled: update.isPending }}>
        <Button size="xs" type="button" variant="ghost" data-testid="session-private-value-receipt-action" disabled={update.isPending} className="h-5 px-1 text-sm font-normal underline decoration-foreground/20 underline-offset-4" onClick={() => update.mutate(action)}>{actionLabels[action]}</Button>
      </PublicPart>}
      {update.isError && <p role="alert" className="basis-full text-red-11">That wasn't saved.</p>}
    </div>
  </li>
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
  return <PublicPart path="computers.privateInputs.activity" value={{}}>
    <ul data-testid="session-private-value-receipts" aria-label="Private value activity" className="w-full min-w-0 space-y-3 [&_li]:text-xs [&_button]:text-xs">
      {groups.map((group) => {
        const [latest, ...earlier] = group.toSorted((a, b) => b.at - a.at)
        if (!latest) return null
        if (!earlier.length) return row(latest)
        return <li key={group[0]?.id}>
          <ul>{row(latest)}</ul>
          <PublicPart path="computers.privateInputs.activity.earlier" value={{}}>
            <details className="mt-1 text-sm text-muted-foreground">
              <summary className="w-fit cursor-pointer list-none underline decoration-foreground/20 underline-offset-4 hover:text-foreground [&::-webkit-details-marker]:hidden">{earlier.length} earlier {earlier.length === 1 ? "use" : "uses"}</summary>
              <ul>{earlier.map(row)}</ul>
            </details>
          </PublicPart>
        </li>
      })}
    </ul>
  </PublicPart>
}
