import { useId } from "react";
import { Lock } from "lucide-react";
import { PRIVATE_VALUE_MEMBER_DIALS, PRIVATE_VALUE_MEMBER_DIAL_LABELS, type PrivateValueMemberDial } from "@openwork/types/den/private-value-layers";
import type { DesktopCommandArgs, PrivateValueSettings } from "@openwork/types/desktop-ipc";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LayoutSectionItemDescription, LayoutSectionItemTitle } from "../settings-layout";
import { currentLocale, t } from "@/i18n";

const ASK_TITLE = () => t("settings.ask_before_private_value");
const ASK_MEANING: Record<PrivateValueMemberDial, string> = {
  get every_time() { return t("settings.you_are_asked_before_each_use"); },
  get per_chat() { return t("settings.the_first_yes_in_a_chat_covers"); },
  get remember() { return t("settings.the_first_yes_is_kept_for_this"); },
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
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <LayoutSectionItemTitle>{ASK_TITLE()}</LayoutSectionItemTitle>
        <ToggleGroup aria-label={ASK_TITLE()} aria-describedby={`${id}-meaning${ask.lockedReason ? ` ${id}-lock` : ""}`} variant="segmented" size="sm" spacing={1}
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
      {ask.lockedReason ? (
        <p id={`${id}-lock`} data-testid="settings-private-values-ask-lock" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock aria-hidden className="size-3 shrink-0" />{ask.lockedReason}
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
  get always() { return t("settings.chose_to_always_allow_this"); }, get chat() { return t("settings.allowed_this_in_one_chat_until_openwork"); }, get exact() { return t("settings.allowed_this_exact_use"); },
  get kept() { return t("settings.kept_this_in_one_chat_until_openwork"); }, get remembered() { return t("settings.remembered_this_source"); }, get organization() { return t("settings.allowed_this_2"); },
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
        <span className="break-words text-xs font-normal text-muted-foreground">{t("settings.source", { source: secret.source })}</span>
      </LayoutSectionItemTitle>
      <ul className="flex flex-col gap-1 ps-3">
        {secret.uses.map((use) => {
          const forget = use.kind === "kept" || use.kind === "remembered";
          const action = forget ? t("settings.forget") : t("settings.stop_allowing");
          const kind = use.kind !== "organization" && use.removable ? REMOVE_KIND[use.kind] : null;
          return (
            <li key={`${use.kind}:${use.sessionId ?? ""}:${use.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="settings-private-values-secret-use" data-kind={use.kind}>
              <div className="flex min-w-0 flex-1 basis-48 flex-col">
                <span className="break-words">{use.place}</span>
                {use.blocked ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3 shrink-0" />{t("settings.not_in_force_blocked_by_your_organization")}</span> : null}
              </div>
              <span className="min-w-0 break-words text-xs text-muted-foreground">{use.by} {USE_ATTRIBUTION[use.kind]}</span>
              {kind ? (
                <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === use.id} aria-label={t("settings.for", { action, name: secret.name, place: use.place })}
                  data-testid="settings-private-values-secret-remove" onClick={() => remove(kind, use.id)}>{action}</Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {secret.askAnyway ? (
        <div className="flex flex-wrap items-center justify-between gap-2 ps-3">
          <LayoutSectionItemDescription className="text-xs">{t("settings.you_chose_to_be_asked_every_time")}</LayoutSectionItemDescription>
          <Button size="xs" variant="outline" disabled={changing !== null} aria-busy={changing === secret.id} aria-label={t("settings.stop_asking_every_time_for", { name: secret.name })}
            data-testid="settings-private-values-secret-remove" onClick={() => remove("ask_anyway", secret.id)}>{t("settings.stop_asking_every_time")}</Button>
        </div>
      ) : null}
    </li>
  );
}

type Activity = PrivateValueSettings["activity"][number];
const RESULT: Record<Activity["result"], string> = { get used() { return t("session.used_verb"); }, get declined() { return t("settings.you_said_no"); }, get blocked() { return t("context_panel.permission_action_deny"); }, get off() { return t("settings.turned_off_here"); }, get failed() { return t("settings.did_not_finish"); } };

export function PrivateValueActivityRow({ entry }: { entry: Activity }) {
  const at = new Date(entry.at);
  return (
    <li data-testid="settings-private-values-activity-row" data-result={entry.result} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
      <time dateTime={at.toISOString()} title={at.toLocaleString(currentLocale())} className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{at.toLocaleTimeString(currentLocale(), { hour: "numeric", minute: "2-digit" })}</time>
      <div className="flex min-w-0 flex-1 basis-40 flex-col">
        <bdi className="break-all font-mono font-medium">{entry.secret}</bdi>
        <span className="break-words text-xs text-muted-foreground">{entry.place}</span>
      </div>
      <div className="ml-auto min-w-0 text-end">
        <div className="inline-flex items-center gap-1">{entry.result === "blocked" ? <Lock aria-hidden className="size-3" /> : null}{RESULT[entry.result]}{entry.automatic ? ` ${t("settings.without_asking")}` : ""}</div>
        {entry.result !== "declined" || entry.by !== "You" ? (
          <div className="break-words text-xs text-muted-foreground">{entry.result === "used" ? t("settings.allowed_this", { by: entry.by }) : t("settings.decision", { by: entry.by })}</div>
        ) : null}
      </div>
    </li>
  );
}
