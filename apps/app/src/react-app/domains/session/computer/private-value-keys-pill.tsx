import { useId } from "react"
import { KeyRound, Lock } from "lucide-react"
import { desktopBridge } from "@/app/lib/desktop"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import { PublicPart } from "@/react-app/kernel/modules/public-part"
import { usePrivateValueAction, usePrivateValueChat } from "./private-value-chat"
import { PrivateValueReceiptList } from "./private-value-receipts"
import { revealHidden } from "./private-value-why"

export function PrivateValueKeysPill({ sessionId }: { sessionId: string }) {
  const { data } = usePrivateValueChat(sessionId)
  const update = usePrivateValueAction(sessionId, (change: { key: string } | { handsOff: boolean }) => "key" in change
    ? desktopBridge.computerStopPrivateValueKey(sessionId, change.key) : desktopBridge.computerSetPrivateValueHandsOff(sessionId, change.handsOff))
  const id = useId()
  if (!data?.enabled) return null
  const actionable = data.receipts.some(receipt => !receipt.done && (receipt.offer === "request_access" || receipt.offer === "ask_next_time"))
  if (!data.keys.length && !actionable && !data.handsOff.on) return null
  const on = data.handsOff.available && data.handsOff.on
  const disabled = !data.handsOff.available || update.isPending
  return <PublicPart key={sessionId} path="computers.privateInputs" value={{}}>
    <Popover>
      <PopoverTrigger data-testid="session-private-value-pill" render={<Button type="button" variant="ghost" size="xs" className="rounded-full bg-muted text-dls-secondary" />}>
        <KeyRound aria-hidden="true" />{data.keys.length ? `${data.keys.length} ${data.keys.length === 1 ? "key" : "keys"}` : "Keys"}{on && " · Hands-off"}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} aria-label="Keys in this chat" data-testid="session-private-value-keys" className="max-h-[min(70vh,var(--available-height))] w-84 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto rounded-2xl px-3 py-0">
        <h3 className="pt-3 text-sm font-medium">Private inputs</h3>
        {data.keys.length > 0 && <p className="pt-2 text-xs text-dls-secondary">Available in this chat</p>}
        {data.keys.length > 0 && <PublicPart path="computers.privateInputs.keys" value={{}}>
          <ul className="divide-y divide-dls-border border-b border-dls-border">
            {data.keys.map((key) => <li key={key.id} data-testid="session-private-value-key" className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1 text-xs leading-4.5 wrap-anywhere text-dls-secondary">
                <code className="font-medium text-dls-text">{revealHidden(key.secret).parts}</code>
                <p>{revealHidden(key.place).parts}</p>
                <p>Allowed by {revealHidden(key.by === "You" ? "you" : key.by).parts}, used {key.uses} {key.uses === 1 ? "time" : "times"}.</p>
              </div>
              {key.stoppable && <PublicPart path="computers.privateInputs.keys.stop" value={{ disabled: update.isPending }}>
                <Button type="button" variant="ghost" size="xs" data-testid="session-private-value-key-stop" disabled={update.isPending} onClick={() => update.mutate({ key: key.id })}>Stop</Button>
              </PublicPart>}
            </li>)}
          </ul>
        </PublicPart>}
        <PublicPart path="computers.privateInputs.handsOff" value={{ disabled }}>
          <div className="space-y-1 py-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={id} className="text-sm font-medium">Don't ask in this chat</label>
              <Switch id={id} size="sm" aria-describedby={`${id}-description`} data-testid="session-private-value-hands-off" checked={on} disabled={disabled} onCheckedChange={(handsOff) => update.mutate({ handsOff })} />
            </div>
            <div id={`${id}-description`} className="space-y-1 text-xs leading-4.5 text-dls-secondary">
              <p>Programs run with these values without asking. A new website still asks.</p>
              {!data.handsOff.available && data.handsOff.lockedReason && <p data-testid="session-private-value-hands-off-lock" className="flex items-start gap-1.5"><Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />{revealHidden(data.handsOff.lockedReason).parts}</p>}
            </div>
            {update.isError && <p role="alert" className="text-xs text-red-11">That wasn't saved.</p>}
          </div>
        </PublicPart>
        {data.receipts.length > 0 && <section className="space-y-2 border-t border-dls-border py-3">
          <PublicPart path="computers.privateInputs.activity.heading" value={{ label: "Recent activity" }}>
            {({ label }) => <h4 className="text-xs font-medium">{label}</h4>}
          </PublicPart>
          <PrivateValueReceiptList sessionId={sessionId} receipts={data.receipts.toSorted((a, b) => b.at - a.at)} />
        </section>}
      </PopoverContent>
    </Popover>
  </PublicPart>
}
