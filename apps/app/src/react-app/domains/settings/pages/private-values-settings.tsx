import { useId } from "react";
import { Lock } from "lucide-react";
import { PRIVATE_VALUE_MEMBER_DIALS, PRIVATE_VALUE_MEMBER_DIAL_LABELS, type PrivateValueMemberDial } from "@openwork/types/den/private-value-layers";
import type { DesktopCommandArgs, PrivateValueSettings } from "@openwork/types/desktop-ipc";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { LayoutSectionItemDescription, LayoutSectionItemTitle } from "../settings-layout";
import { currentLocale } from "@/i18n";

const ASK_TITLE = "Ask before using a private value";
const ASK_MEANING: Record<PrivateValueMemberDial, string> = {
  every_time: "You are asked before each use.",
  per_chat: "The first yes in a chat covers that secret for programs in that chat, or for that website. A new website still asks.",
  remember: "The first yes is kept for this workspace or that website until you remove it. A new website still asks.",
};

export function PrivateValueAsk({ ask, busy, onChoose }: {
  ask: PrivateValueSettings["ask"];
  busy: boolean;
  onChoose: (choice: PrivateValueMemberDial) => void;
}) {
  const id = useId();
  const available = PRIVATE_VALUE_MEMBER_DIALS.slice(0, PRIVATE_VALUE_MEMBER_DIALS.indexOf(ask.max) + 1);
  const selected = available.includes(ask.dial) ? ask.dial : ask.max;
  return (
    <div className="flex w-full flex-col gap-2" data-testid="settings-private-values-ask">
      <PublicPart path="settings.environment.privateValues.ask" value={{ disabled: busy }}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <LayoutSectionItemTitle>{ASK_TITLE}</LayoutSectionItemTitle>
          <ToggleGroup aria-label={ASK_TITLE} aria-describedby={`${id}-meaning${ask.lockedReason ? ` ${id}-lock` : ""}`} variant="segmented" size="sm" spacing={1}
            className="max-w-full flex-wrap" disabled={busy} value={[selected]} onValueChange={([value]) => {
              const next = available.find((choice) => choice === value);
              if (next && next !== selected) onChoose(next);
            }}>
            {PRIVATE_VALUE_MEMBER_DIALS.map((choice) => (
              <ToggleGroupItem key={choice} value={choice} data-value={choice} data-testid="settings-private-values-ask-option" disabled={!available.includes(choice)}
                className="text-xs disabled:opacity-100">
                {PRIVATE_VALUE_MEMBER_DIAL_LABELS[choice]}
                {!available.includes(choice) ? <Lock aria-hidden className="size-3" /> : null}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <p id={`${id}-meaning`} className="text-sm text-muted-foreground">{ASK_MEANING[selected]}</p>
      </PublicPart>
      {ask.lockedReason ? (
        <PublicPart path="settings.environment.privateValues.ask.policy" value={{}}>
          <p id={`${id}-lock`} data-testid="settings-private-values-ask-lock" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden className="size-3 shrink-0" />{ask.lockedReason}
          </p>
        </PublicPart>
      ) : null}
    </div>
  );
}

type Secret = PrivateValueSettings["secrets"][number];
type Use = Secret["uses"][number];
type RemoveKind = DesktopCommandArgs<"computerRemovePrivateValue">[0];
const REMOVE_KIND = { always: "grant", chat: "grant", exact: "always", kept: "kept", remembered: "remembered" } as const satisfies Record<Exclude<Use["kind"], "organization">, RemoveKind>;

const USE_ATTRIBUTION: Record<Use["kind"], string> = {
  always: "chose to always allow this", chat: "allowed this in one chat until OpenWork quits", exact: "allowed this exact use",
  kept: "kept this in one chat until OpenWork quits", remembered: "remembered this source", organization: "allowed this",
};

export function PrivateValueSecretRow({ secret, changing, remove }: {
  secret: Secret;
  changing: string | null;
  remove: (kind: RemoveKind, id: string) => void;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-1 py-3" data-testid="settings-private-values-secret">
      <PublicPart path="settings.environment.privateValues.secret" value={{}}>
        <LayoutSectionItemTitle className="flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <bdi className="break-all font-mono">{secret.name}</bdi>
          <span className="break-words text-xs font-normal text-muted-foreground">Source: {secret.source}</span>
        </LayoutSectionItemTitle>
      </PublicPart>
      <ul className="flex flex-col gap-1 ps-3">
        {secret.uses.map((use) => {
          const forget = use.kind === "kept" || use.kind === "remembered";
          const action = forget ? "Forget" : "Stop allowing";
          const kind = use.kind !== "organization" && use.removable ? REMOVE_KIND[use.kind] : null;
          return (
            <li key={`${use.kind}:${use.sessionId ?? ""}:${use.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="settings-private-values-secret-use" data-kind={use.kind}>
              <PublicPart path="settings.environment.privateValues.secret.use" value={{}}>
                <div className="flex min-w-0 flex-1 basis-48 flex-col">
                  <span className="break-words">{use.place}</span>
                  {use.blocked ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3 shrink-0" />Not in force: blocked by your organization</span> : null}
                </div>
                <span className="min-w-0 break-words text-xs text-muted-foreground">{use.by} {USE_ATTRIBUTION[use.kind]}</span>
              </PublicPart>
              {kind ? (
                <PublicPart path="settings.environment.privateValues.secret.remove" value={{ disabled: changing !== null }}>
                  <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === use.id} aria-label={`${action} ${secret.name} for ${use.place}`}
                    data-testid="settings-private-values-secret-remove" onClick={() => remove(kind, use.id)}>{action}</Button>
                </PublicPart>
              ) : null}
            </li>
          );
        })}
      </ul>
      {secret.askAnyway ? (
        <div className="flex flex-wrap items-center justify-between gap-2 ps-3">
          <LayoutSectionItemDescription className="text-xs">You chose to be asked every time</LayoutSectionItemDescription>
          <PublicPart path="settings.environment.privateValues.secret.stopAsking" value={{ disabled: changing !== null }}>
            <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === secret.id} aria-label={`Stop asking every time for ${secret.name}`}
              data-testid="settings-private-values-secret-remove" onClick={() => remove("ask_anyway", secret.id)}>Stop asking every time</Button>
          </PublicPart>
        </div>
      ) : null}
    </li>
  );
}

type Activity = PrivateValueSettings["activity"][number];
const RESULT: Record<Activity["result"], string> = { used: "Used", declined: "You said no", blocked: "Blocked", off: "Turned off here", failed: "Did not finish" };

export function PrivateValueActivityRow({ entry }: { entry: Activity }) {
  const at = new Date(entry.at);
  return (
    <li data-testid="settings-private-values-activity-row" data-result={entry.result} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
      <PublicPart path="settings.environment.privateValues.activity" value={{}}>
        <time dateTime={at.toISOString()} title={at.toLocaleString(currentLocale())} className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{at.toLocaleTimeString(currentLocale(), { hour: "numeric", minute: "2-digit" })}</time>
        <div className="flex min-w-0 flex-1 basis-40 flex-col">
          <bdi className="break-all font-mono font-medium">{entry.secret}</bdi>
          <span className="break-words text-xs text-muted-foreground">{entry.place}</span>
        </div>
        <div className="ml-auto min-w-0 text-end">
          <div className="inline-flex items-center gap-1">{entry.result === "blocked" ? <Lock aria-hidden className="size-3" /> : null}{RESULT[entry.result]}{entry.automatic ? " without asking" : ""}</div>
          {entry.result !== "declined" || entry.by !== "You" ? (
            <div className="break-words text-xs text-muted-foreground">{entry.result === "used" ? `${entry.by} allowed this` : `Decision: ${entry.by}`}</div>
          ) : null}
        </div>
      </PublicPart>
    </li>
  );
}
