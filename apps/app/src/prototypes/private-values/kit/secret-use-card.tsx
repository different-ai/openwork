import { useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, ChevronRight, EyeOff, KeyRound, Lock, SquareTerminal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS,
  host, line, placeName, resolve, secretNames, sourceLabel, useQuestion,
  type Member, type OfferScope, type OrgPolicy, type Place, type Secret, type Use,
} from "../model";
import { Stage } from "./case-layout";
import type { SecretUseCardProps } from "./contracts";
import { WhyStack } from "./why-stack";

const secondary = "text-[12px] leading-5 text-dls-secondary";
const chord = "font-mono text-xs opacity-70";

function displayPlace(place: Place): Place {
  if (place.kind === "program" && /\.sh$/.test(place.command[0] ?? "")) {
    return { ...place, command: place.command.slice(0, 1) };
  }
  return place;
}

function Question({ use, question }: { use: Use; question: string }) {
  const names = secretNames(use.secrets);
  const name = placeName(use.place);
  const placeStart = question.length - name.length - 1;
  return (
    <>
      {question.slice(0, 4)}
      {use.secrets.length <= 2 ? use.secrets.map((secret, index) => (
        <span key={secret.id}>{index > 0 ? " and " : null}<code className="font-mono">{secret.name}</code></span>
      )) : names}
      {question.slice(4 + names.length, placeStart)}
      <code className="font-mono">{name}</code>?
    </>
  );
}

function StateLine({ secret, place, computer }: { secret: Secret; place: Place; computer: string }) {
  const origin = secret.source.kind === "paste"
    ? "Pasted by you"
    : secret.source.kind === "sealed"
      ? `Kept from ${secret.source.from}`
      : `From ${sourceLabel(secret)}`;

  return (
    <p>
      {origin}
      {place.kind === "program" ? (
        <>, into {place.written ? "a script written in this chat" : <code className="font-mono">{placeName(displayPlace(place))}</code>} on {computer}.</>
      ) : place.kind === "request" ? (
        <>, sent in a request to <code className="font-mono">{host(place.url)}</code>.</>
      ) : (
        <>, typed into the {place.field} field on <code className="font-mono">{host(place.url)}</code>.</>
      )}
    </p>
  );
}

function TechnicalDetails({ uses }: { uses: Use[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        className="group flex items-center gap-1.5 rounded-sm py-0.5 text-dls-secondary transition-colors hover:text-dls-text focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight aria-hidden="true" size={14} strokeWidth={1.5} className="transition-transform duration-150 ease-out group-data-panel-open:rotate-90 motion-reduce:transition-none" />
        Technical details
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-1.5 space-y-2 border-l border-dls-border pl-3 font-mono text-[11px] leading-4.5 wrap-anywhere">
          {uses.map(({ place, secrets }, index) => (
            <li key={index} className="space-y-1.5">
              <p className="text-dls-text" dir="ltr">
                {place.kind === "program" ? line(place.command) : place.kind === "request" ? `${place.method} ${place.url}` : place.url}
              </p>
              {secrets.map((secret) => (
                <div key={secret.id} className="space-y-0.5 text-dls-secondary">
                  <p dir="ltr">{secret.source.kind === "command" ? line(secret.source.command) : sourceLabel(secret)}</p>
                  <p>{place.kind === "program" ? `Passed as $${secret.name}` : place.kind === "request" ? "Sent in the Authorization header" : `Typed into the ${place.field} field`}</p>
                </div>
              ))}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function SecretUseCard({ use, outcome, computer = "This Mac", onAnswer, plan, notice, rows, onceOnly, ready = true }: SecretUseCardProps) {
  const uses = plan ?? [use];
  const entries = uses.flatMap(({ place, secrets }, index) => secrets.map((secret) => ({ index, place, secret })));
  const count = new Set(entries.map(({ secret }) => secret.id)).size;
  const titleUse = { ...use, place: displayPlace(use.place) };
  const question = plan ? `Use ${count} private values for this task?` : useQuestion(titleUse);
  const Icon = use.place.kind === "program" ? SquareTerminal : KeyRound;

  const offers = outcome.offers
    .filter(({ scope }) => !plan || scope !== "workspace")
    .map((offer) => ({
      ...offer,
      label: plan && offer.scope === "chat" ? "Allow for this task" : offer.label,
      covers: plan ? (offer.scope === "chat" ? "The listed values and places for this task." : "Only the listed uses, once each.") : offer.covers,
      available: offer.available && (!onceOnly || offer.scope === "once"),
      lockedReason: offer.lockedReason ?? (offer.scope !== "once" ? onceOnly?.reason : undefined),
    }));
  const once = offers.find((offer) => offer.scope === "once");
  const suggested = onceOnly ? "once" : plan && outcome.suggested === "workspace" ? "chat" : outcome.suggested;
  const primary = offers.find((offer) => offer.scope === suggested && offer.available) ?? once;
  const outline = onceOnly ? undefined : primary?.scope === "once"
    ? offers.find((offer) => offer.scope !== "once" && offer.available)
    : once?.available ? once : undefined;
  const lockedReason = outcome.offers.find((offer) => !offer.available)?.lockedReason ?? onceOnly?.reason;
  const lockedOffers = offers.filter((offer) => !offer.available);
  const availableCount = offers.filter((offer) => offer.available).length;
  const showMoreMenu = availableCount > 1;
  const menuLockNote = lockedOffers[0]?.lockedReason;

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target) || target.closest('[aria-haspopup][aria-expanded="true"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onAnswer?.("deny");
    } else if (event.key === "Enter" && ready && primary?.available && !target.closest('button, a[href], input, textarea, select, [contenteditable], [role="button"]')) {
      event.preventDefault();
      event.stopPropagation();
      onAnswer?.(primary.scope);
    }
  }

  return (
    <section
      className="overflow-hidden border-b border-dls-border bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      data-testid="prototype-secret-use-card"
      aria-label={question}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-hover text-dls-secondary">
            <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
          </div>
          <div className={cn("@container min-w-0 flex-1 space-y-1.5 wrap-anywhere", secondary)}>
            <h3 className="text-[13px] font-medium leading-5 text-dls-text">
              {plan ? question : <Question use={titleUse} question={question} />}
            </h3>
            {plan || entries.length > 1 ? (
              <ul className="divide-y divide-dls-border">
                {entries.map(({ index, place, secret }) => (
                  <li key={`${index}-${secret.id}`} className="grid grid-cols-1 gap-x-3 py-1 @sm:grid-cols-[1.2fr_1fr_1.2fr]">
                    <code className="font-mono text-dls-text">{secret.name}</code>
                    <span>{sourceLabel(secret)}</span>
                    <code className="font-mono">{placeName(displayPlace(place))}</code>
                  </li>
                ))}
              </ul>
            ) : entries[0] ? <StateLine secret={entries[0].secret} place={use.place} computer={computer} /> : null}
            {rows}
            {notice ? <div className={notice.tone === "warning" ? "font-medium text-amber-11" : undefined}>{notice.text}</div> : null}
            {lockedReason ? (
              <p className="flex items-start gap-1.5">
                <Lock size={14} strokeWidth={1.5} aria-hidden="true" className="mt-[3px] shrink-0" />
                <span>{lockedReason}</span>
              </p>
            ) : null}
            <TechnicalDetails uses={uses} />
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-0.5">
              <p className="flex items-center gap-1.5">
                <EyeOff size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                <span>The model never sees {count === 1 ? "this value" : "these values"}.</span>
              </p>
              <div className="-mr-2">
                <WhyStack trace={outcome.trace} variant="popover" />
              </div>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" className="text-dls-secondary" onClick={() => onAnswer?.("deny")}>
            Don't allow <kbd className={chord} aria-hidden="true">esc</kbd>
          </Button>
          {outline ? (
            <Button type="button" variant="outline" size="sm" disabled={!ready} onClick={() => onAnswer?.(outline.scope)}>
              {outline.label}
            </Button>
          ) : null}
          {primary ? (
            <Button type="button" size="sm" disabled={!ready || !primary.available} onClick={() => onAnswer?.(primary.scope)}>
              {primary.label} <kbd className={chord} aria-hidden="true">⏎</kbd>
            </Button>
          ) : null}
          {showMoreMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon-sm" aria-label="More choices" />}>
                <ChevronDown aria-hidden="true" strokeWidth={1.5} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 max-w-(--available-width) min-w-0">
                {offers.map((offer) => {
                  const isDefault = offer.available && offer.scope === primary?.scope;
                  return (
                    <DropdownMenuItem
                      key={offer.scope}
                      disabled={!ready || !offer.available}
                      title={offer.available ? offer.covers : offer.lockedReason}
                      className={cn("items-center justify-between gap-2", !offer.available && "text-muted-foreground")}
                      onClick={() => onAnswer?.(offer.scope)}
                    >
                      <span className="truncate">{offer.label}</span>
                      {!offer.available ? (
                        <Lock aria-hidden="true" strokeWidth={1.5} className="size-3.5 shrink-0 text-muted-foreground" />
                      ) : isDefault ? (
                        <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5 shrink-0 text-muted-foreground" />
                      ) : null}
                    </DropdownMenuItem>
                  );
                })}
                {menuLockNote ? (
                  <>
                    <DropdownMenuSeparator />
                    <div className="flex items-start gap-1.5 px-2 py-1.5 text-xs leading-4 text-muted-foreground">
                      <Lock aria-hidden="true" strokeWidth={1.5} className="mt-0.5 size-3 shrink-0" />
                      <span>{menuLockNote}</span>
                    </div>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
    </section>
  );
}

type PreviewCase = Omit<SecretUseCardProps, "outcome" | "onAnswer"> & { label: string; policy?: OrgPolicy; member?: Member };

const request: Use = { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi };
const page: Use = { secrets: [SECRETS.payroll], place: PLACES.payrollPage };
const previewCases: PreviewCase[] = [
  { label: "First use", use: FIRST_USE },
  { label: "Request", use: request },
  { label: "Page", use: page },
  { label: "Capped at one chat", use: FIRST_USE, policy: POLICIES.balanced, member: MEMBERS.priya },
  { label: "Ask every time", use: { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi }, policy: POLICIES.trusting, member: MEMBERS.omar },
  { label: "Four values in one run", use: { secrets: [SECRETS.freestyle, SECRETS.daytona, SECRETS.github, SECRETS.gemini], place: PLACES.deploy } },
  { label: "Three planned uses", use: FIRST_USE, plan: [FIRST_USE, request, page] },
  {
    label: "Warning and one use only",
    use: { ...request, place: { ...PLACES.freestyleApi, url: `${PLACES.freestyleApi.url}\u200B` } },
    notice: { tone: "warning", text: "This request has a hidden character." },
    onceOnly: { reason: "Requests with hidden characters can only be allowed once." },
  },
];

function PreviewStage({ label, policy = POLICIES.open, member = MEMBERS.maya, ...props }: PreviewCase) {
  const [answer, setAnswer] = useState<OfferScope | "deny" | null>(null);
  return (
    <Stage label={label} className="w-full max-w-[720px]">
      <SecretUseCard {...props} outcome={resolve({ policy, member, chat: CHAT, use: props.use })} onAnswer={setAnswer} />
      <p className="text-xs text-muted-foreground" aria-live="polite">Last answer: {answer ?? "None yet"}</p>
    </Stage>
  );
}

export function Preview() {
  return (
    <div className="flex flex-col gap-6">
      {previewCases.map((preview) => <PreviewStage key={preview.label} {...preview} />)}
    </div>
  );
}
