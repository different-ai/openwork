import { useId } from "react";
import { Lock } from "lucide-react";
import { PRIVATE_VALUE_MEMBER_DIALS, type PrivateValueMemberDial } from "@openwork/types/den/private-value-layers";
import { t } from "@/i18n";
import type { DesktopCommandArgs, PrivateValueSettings } from "@openwork/types/desktop-ipc";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LayoutSectionItemDescription, LayoutSectionItemTitle } from "../settings-layout";

const ASK_TITLE_KEY = "settings.computer.ask_title";
const ASK_MEANING: Record<PrivateValueMemberDial, string> = {
  every_time: "settings.computer.ask_every_time_meaning",
  per_chat: "settings.computer.ask_per_chat_meaning",
  remember: "settings.computer.ask_remember_meaning",
};
const DIAL_LABEL_KEYS: Record<PrivateValueMemberDial, string> = {
  every_time: "settings.computer.ask_every_time",
  per_chat: "settings.computer.ask_per_chat",
  remember: "settings.computer.ask_remember",
};

function layerName(name: string) {
  return name === "Everyone" ? t("settings.ai.everyone") : name === "You" ? t("settings.computer.you") : name;
}

function lockedReasonLabel(reason: string) {
  const blocked = reason.match(/^Blocked by (.+)\.$/);
  if (blocked) return t("settings.computer.locked_blocked", { name: layerName(blocked[1]) });
  const everyTime = reason.match(/^(.+) asks you every time\.$/);
  if (everyTime) return t("settings.computer.locked_every_time", { name: layerName(everyTime[1]) });
  const oneChat = reason.match(/^(.+) limits approvals to one chat\.$/);
  if (oneChat) return t("settings.computer.locked_one_chat", { name: layerName(oneChat[1]) });
  const preApproved = reason.match(/^(.+) requires allowing this without asking\.$/);
  if (preApproved) return t("settings.computer.locked_pre_approved", { name: layerName(preApproved[1]) });
  return reason;
}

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
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <LayoutSectionItemTitle>{t(ASK_TITLE_KEY)}</LayoutSectionItemTitle>
        <ToggleGroup aria-label={t(ASK_TITLE_KEY)} aria-describedby={`${id}-meaning${ask.lockedReason ? ` ${id}-lock` : ""}`} variant="segmented" size="sm" spacing={1}
          className="max-w-full flex-wrap" disabled={busy} value={[selected]} onValueChange={([value]) => {
            const next = available.find((choice) => choice === value);
            if (next && next !== selected) onChoose(next);
          }}>
          {PRIVATE_VALUE_MEMBER_DIALS.map((choice) => (
            <ToggleGroupItem key={choice} value={choice} data-value={choice} data-testid="settings-private-values-ask-option" disabled={!available.includes(choice)}
              className="text-xs disabled:opacity-100">
              {t(DIAL_LABEL_KEYS[choice])}
              {!available.includes(choice) ? <Lock aria-hidden className="size-3" /> : null}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <p id={`${id}-meaning`} className="text-sm text-muted-foreground">{t(ASK_MEANING[selected])}</p>
      {ask.lockedReason ? (
        <p id={`${id}-lock`} data-testid="settings-private-values-ask-lock" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock aria-hidden className="size-3 shrink-0" />{lockedReasonLabel(ask.lockedReason)}
        </p>
      ) : null}
    </div>
  );
}

type Secret = PrivateValueSettings["secrets"][number];
type Use = Secret["uses"][number];
type RemoveKind = DesktopCommandArgs<"computerRemovePrivateValue">[0];
const REMOVE_KIND = { always: "grant", chat: "grant", exact: "always", kept: "kept", remembered: "remembered" } as const satisfies Record<Exclude<Use["kind"], "organization">, RemoveKind>;

const USE_ATTRIBUTION: Record<Use["kind"], string> = {
  always: "settings.computer.attribution_always", chat: "settings.computer.attribution_chat", exact: "settings.computer.attribution_exact",
  kept: "settings.computer.attribution_kept", remembered: "settings.computer.attribution_remembered", organization: "settings.computer.attribution_organization",
};

export function PrivateValueSecretRow({ secret, changing, remove }: {
  secret: Secret;
  changing: string | null;
  remove: (kind: RemoveKind, id: string) => void;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-1 py-3" data-testid="settings-private-values-secret">
      <LayoutSectionItemTitle className="flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <bdi className="break-all font-mono">{secret.name}</bdi>
        <span className="break-words text-xs font-normal text-muted-foreground">{t("settings.computer.source", { source: secret.source })}</span>
      </LayoutSectionItemTitle>
      <ul className="flex flex-col gap-1 ps-3">
        {secret.uses.map((use) => {
          const forget = use.kind === "kept" || use.kind === "remembered";
          const action = forget ? t("settings.computer.forget") : t("settings.computer.stop_allowing");
          const kind = use.kind !== "organization" && use.removable ? REMOVE_KIND[use.kind] : null;
          return (
            <li key={`${use.kind}:${use.sessionId ?? ""}:${use.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="settings-private-values-secret-use" data-kind={use.kind}>
              <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="break-words">{use.place}</span>
                {use.blocked ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3 shrink-0" />{t("settings.computer.not_in_force")}</span> : null}
              </div>
              <span className="min-w-0 break-words text-xs text-muted-foreground">{layerName(use.by)} {t(USE_ATTRIBUTION[use.kind])}</span>
              {kind ? (
                <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === use.id} aria-label={t("settings.computer.remove_secret_for", { action, name: secret.name, place: use.place })}
                  data-testid="settings-private-values-secret-remove" onClick={() => remove(kind, use.id)}>{action}</Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {secret.askAnyway ? (
        <div className="flex flex-wrap items-center justify-between gap-2 ps-3">
          <LayoutSectionItemDescription className="text-xs">{t("settings.computer.asked_every_time")}</LayoutSectionItemDescription>
          <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === secret.id} aria-label={t("settings.computer.stop_asking_for", { name: secret.name })}
            data-testid="settings-private-values-secret-remove" onClick={() => remove("ask_anyway", secret.id)}>{t("settings.computer.stop_asking")}</Button>
        </div>
      ) : null}
    </li>
  );
}

type Activity = PrivateValueSettings["activity"][number];
const RESULT: Record<Activity["result"], string> = { used: "settings.computer.result_used", declined: "settings.computer.result_declined", blocked: "settings.computer.result_blocked", off: "settings.computer.result_off", failed: "settings.computer.result_failed" };

export function PrivateValueActivityRow({ entry }: { entry: Activity }) {
  const at = new Date(entry.at);
  return (
    <li data-testid="settings-private-values-activity-row" data-result={entry.result} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
      <time dateTime={at.toISOString()} title={at.toLocaleString()} className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
      <div className="flex min-w-0 flex-1 basis-40 flex-col">
        <bdi className="break-all font-mono font-medium">{entry.secret}</bdi>
        <span className="break-words text-xs text-muted-foreground">{entry.place}</span>
      </div>
      <div className="ml-auto min-w-0 text-end">
        <div className="inline-flex items-center gap-1">{entry.result === "blocked" ? <Lock aria-hidden className="size-3" /> : null}{t(RESULT[entry.result])}{entry.automatic ? t("settings.computer.without_asking") : ""}</div>
        {entry.result !== "declined" || entry.by !== "You" ? (
          <div className="break-words text-xs text-muted-foreground">{entry.result === "used" ? t("settings.computer.by_allowed", { by: layerName(entry.by) }) : t("settings.computer.decision_by", { by: layerName(entry.by) })}</div>
        ) : null}
      </div>
    </li>
  );
}
