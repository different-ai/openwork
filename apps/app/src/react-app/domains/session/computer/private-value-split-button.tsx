import { Check, ChevronDown, Lock } from "lucide-react"
import type { PrivateValueDecision } from "@openwork/types/desktop-ipc"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { revealHidden, visiblePrivateValueText } from "./private-value-why"
import { t } from "@/i18n"

type Scope = PrivateValueDecision["suggested"]
const actionIds = { once: "session-computer-credential-allow", chat: "session-computer-credential-always", always: "session-computer-credential-always-everywhere" }
export function privateValuePrimary(offers: PrivateValueDecision["offers"], suggested: Scope) {
  return offers.find((offer) => offer.available && offer.scope === suggested) ?? offers.findLast((offer) => offer.available)
}

export function PrivateValueSplitButton({ offers, suggested, lock, disabled, busy, onChoose }: Pick<PrivateValueDecision, "offers" | "suggested" | "lock"> & {
  disabled: boolean; busy: boolean; onChoose: (scope: Scope) => void
}) {
  const primary = privateValuePrimary(offers, suggested)
  if (!primary) return null
  const outline = offers.find((offer) => offer.available && offer.scope !== primary.scope)
  const inactive = disabled || busy
  return <>
    {outline && <Button type="button" size="sm" variant="outline" disabled={inactive} data-testid={actionIds[outline.scope]} onClick={() => onChoose(outline.scope)}>{revealHidden(outline.label).parts}</Button>}
    <span data-testid="session-computer-credential-primary" className="inline-flex min-w-0 max-w-full items-center rounded-xl">
      <Button type="button" size="sm" disabled={inactive} aria-busy={busy || undefined} data-testid={actionIds[primary.scope]} data-primary="true" className={outline ? "min-w-0 shrink rounded-r-none border-0 shadow-none before:hidden focus-visible:z-10" : undefined} onClick={() => onChoose(primary.scope)}>
        <span className="truncate">{revealHidden(primary.label).parts}</span><kbd aria-hidden="true" className="ml-1 font-mono text-xs opacity-65">⏎</kbd>
      </Button>
      {outline && <DropdownMenu>
        <DropdownMenuTrigger disabled={inactive} data-testid="session-computer-credential-more" aria-label={t("session.more_choices")} aria-haspopup="menu" render={<Button type="button" size="sm" className="w-7 rounded-l-none border-0 px-0 shadow-none before:hidden after:absolute after:inset-y-1.5 after:left-0 after:w-px after:bg-background/25 focus-visible:z-10" />}><ChevronDown className="size-3.5" aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="session-computer-credential-menu" className="w-max max-w-(--available-width) rounded-2xl p-1">
          {offers.map((offer) => <DropdownMenuItem key={offer.scope} data-testid={offer.scope !== outline.scope && offer.scope !== primary.scope ? actionIds[offer.scope] : undefined} disabled={!offer.available || inactive} title={visiblePrivateValueText(offer.lockedReason ?? offer.covers)}
            className="justify-between gap-4 rounded-xl px-2.5 py-1.5 text-xs whitespace-nowrap" onClick={() => { if (offer.available && !inactive) onChoose(offer.scope) }}>
            <span className="truncate">{revealHidden(offer.label).parts}</span>
            {!offer.available ? <Lock className="size-3.5" aria-label={t("common.locked")} /> : primary.scope === offer.scope ? <Check className="size-3.5" aria-label={t("session.suggested")} /> : null}
          </DropdownMenuItem>)}
          {lock && <><DropdownMenuSeparator className="mx-1 my-1" /><p className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground" title={visiblePrivateValueText(lock)}><Lock className="size-3 shrink-0" aria-hidden="true" /><span className="truncate">{revealHidden(lock).parts}</span></p></>}
        </DropdownMenuContent>
      </DropdownMenu>}
    </span>
  </>
}
