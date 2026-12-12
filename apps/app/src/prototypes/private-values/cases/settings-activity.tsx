import { Lock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { defineCase } from "../case";
import { Notes, StateTabs } from "../kit/case-layout";
import { Group, LayoutSection, Row, SettingsFrame } from "../kit/settings-kit";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, grantPlace, placeAction, placeName, resolve, secretNames, type Chat, type Member, type PolicyName, type Use } from "../model";

const DAYS = ["Today", "Yesterday"] as const;
type Day = (typeof DAYS)[number];
type SecretKey = keyof typeof SECRETS;
type PlaceKey = keyof typeof PLACES;
type Result = "used" | "blocked" | "declined";
type PreviewState = "filled" | "empty" | "loading";
type Action = { key: string; label: "Stop allowing" | "Ask me next time"; confirmation: string };
type ActivityEvent = {
  id: string;
  chatId: string;
  day: Day;
  minute: number;
  secret: SecretKey;
  place: PlaceKey;
  use: Use;
  result: Result;
  decision: string;
  action?: Action;
};
type ActivityEntry = ActivityEvent & { count: number };

type HistoryOptions = {
  policy?: PolicyName;
  support?: boolean;
  approval?: "chat" | "workspace";
  answer?: "allow" | "deny";
  chatId?: string;
  count?: number;
};

function events(day: Day, minute: number, secret: SecretKey, place: PlaceKey, options: HistoryOptions = {}): ActivityEvent[] {
  const use = { secrets: [SECRETS[secret]], place: PLACES[place] };
  const chatId = options.chatId ?? `${day}-${minute}`;
  const chat: Chat = { ...CHAT, id: chatId, grants: options.approval === "chat" ? grantFor(use, "chat", { ...CHAT, id: chatId }) : [] };
  const member: Member = {
    ...MEMBERS.maya,
    teamIds: options.support ? MEMBERS.sam.teamIds : MEMBERS.maya.teamIds,
    grants: options.approval === "workspace" ? grantFor(use, "workspace", chat) : [],
  };
  const policy = POLICIES[options.policy ?? "trusting"];
  const outcome = resolve({ policy, member, chat, use });
  const result = outcome.result === "blocked" ? "blocked" : outcome.result === "ask" && options.answer === "deny" ? "declined" : "used";
  const decision = outcome.result === "ask" ? result === "declined" ? "You said no" : "Asked, you allowed once" : outcome.summary.replace(/\.$/, "");
  const canAsk = outcome.result === "auto" && outcome.by.layer === "team" && resolve({ policy, member: { ...member, askAnyway: [SECRETS[secret].id] }, chat, use }).result === "ask";
  let action: Action | undefined;
  if (canAsk) {
    action = { key: `ask-${secret}`, label: "Ask me next time", confirmation: "Will ask next time" };
  } else if (outcome.result === "auto" && (outcome.by.layer === "member" || outcome.by.layer === "chat")) {
    action = {
      key: `${outcome.by.layer === "chat" ? chatId : "workspace"}-${secret}-${grantPlace(use.place)}`,
      label: "Stop allowing",
      confirmation: "Approval removed",
    };
  }
  return Array.from({ length: options.count ?? 1 }, (_, offset) => ({
    id: `${day}-${minute - offset}`, chatId, day, minute: minute - offset, secret, place, use, result, decision, action,
  }));
}

const HISTORY = [
  ...events("Today", 674, "freestyle", "listVms", { policy: "balanced", approval: "chat", chatId: CHAT.id, count: 12 }),
  ...events("Today", 653, "daytona", "stopIdle"),
  ...events("Today", 622, "stripeLive", "stripeApi", { answer: "allow" }),
  ...events("Today", 598, "freestyle", "stopIdle", { support: true }),
  ...events("Today", 576, "freestyle", "unknownApi", { answer: "deny" }),
  ...events("Today", 565, "github", "summarize", { approval: "workspace" }),
  ...events("Today", 548, "payroll", "payrollPage", { answer: "allow" }),
  ...events("Today", 531, "freestyle", "freestyleApi"),
  ...events("Yesterday", 1046, "freestyle", "summarize"),
  ...events("Yesterday", 982, "accessToken", "unknownApi", { answer: "deny" }),
  ...events("Yesterday", 954, "daytona", "listVms", { count: 3 }),
  ...events("Yesterday", 918, "gemini", "summarize", { approval: "workspace" }),
  ...events("Yesterday", 875, "payroll", "payrollPage", { policy: "open", approval: "chat" }),
  ...events("Yesterday", 847, "github", "listVms", { policy: "balanced", answer: "allow" }),
];

function collapseHistory(history: ActivityEvent[]) {
  const rows: ActivityEntry[] = [];
  for (const event of history) {
    const previous = rows.at(-1);
    if (event.result === "used" && previous?.result === "used" && previous.day === event.day && previous.chatId === event.chatId && previous.secret === event.secret && previous.place === event.place && previous.decision === event.decision) {
      previous.count += 1;
    } else {
      rows.push({ ...event, count: 1 });
    }
  }
  return rows;
}

const ACTIVITY = collapseHistory(HISTORY);
const SECRET_LABELS = { all: "All secrets", ...Object.fromEntries(Object.entries(SECRETS).map(([key, secret]) => [key, secret.name])) };
const RESULT_LABELS = { all: "All results", used: "Used", blocked: "Blocked", declined: "Declined" };

function ActivityFilter<T extends string>({ label, value, labels, onChange, disabled, width }: {
  label: string;
  value: T;
  labels: Record<string, string>;
  onChange: (value: T) => void;
  disabled: boolean;
  width: string;
}) {
  return (
    <Select value={value} onValueChange={(next) => { if (next !== null) onChange(next); }} disabled={disabled}>
      <SelectTrigger aria-label={label} size="sm" className={width}><SelectValue>{labels[value]}</SelectValue></SelectTrigger>
      <SelectContent align="start">
        {Object.entries(labels).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function formatTime(minute: number) {
  const hour = Math.floor(minute / 60);
  const minutes = String(minute % 60).padStart(2, "0");
  return { label: `${hour % 12 || 12}:${minutes} ${hour < 12 ? "AM" : "PM"}`, dateTime: `${String(hour).padStart(2, "0")}:${minutes}` };
}

function ActivityRow({ entry, changed, onChange }: { entry: ActivityEntry; changed: boolean; onChange: () => void }) {
  const { use, result, count, decision, action } = entry;
  const names = secretNames(use.secrets);
  const isIdentifier = /^[A-Z0-9_]+$/.test(names);
  const place = placeName(use.place);
  const destination = placeAction(use.place);
  const actionLabel = changed ? "Undo" : action?.label;
  const time = formatTime(entry.minute);
  return (
    <Row className="min-h-11 items-center gap-x-4 py-2" data-result={result}>
      <time dateTime={time.dateTime} className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{time.label}</time>
      <div className="min-w-0 flex-1 basis-48">
        <p className={result === "used" ? "break-words text-[13px] font-medium text-foreground" : "break-words text-[13px] font-medium text-muted-foreground"}>
          {result === "used" ? "Used " : "Did not use "}
          <span className={isIdentifier ? "font-mono" : undefined}>{names}</span>
          {" to "}
          {destination.slice(0, -place.length)}<span className="font-mono">{place}</span>
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            {result === "blocked" && <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />}
            {decision}
          </span>
          {count > 1 && (
            <span className="rounded bg-muted px-1.5 py-px text-[11px] font-medium tabular-nums text-muted-foreground">
              {count} uses
            </span>
          )}
        </div>
      </div>
      {action && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {changed ? <span role="status" className="text-xs text-muted-foreground">{action.confirmation}</span> : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={changed ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}
            onClick={onChange}
            aria-label={`${actionLabel}: ${names}`}
          >
            {actionLabel}
          </Button>
        </div>
      )}
    </Row>
  );
}

function ActivitySkeleton() {
  return (
    <li aria-busy="true" aria-label="Loading activity">
      {DAYS.map((day, index) => (
        <div key={day} className="border-b border-border last:border-b-0">
          <div className={index > 0 ? "flex items-center justify-between pt-4 pb-1.5" : "flex items-center justify-between pt-2.5 pb-1.5"} aria-hidden="true">
            <Skeleton className="h-3.5 w-16 motion-reduce:animate-none" />
            <Skeleton className="h-3 w-12 motion-reduce:animate-none" />
          </div>
          <ul className="divide-y divide-border border-t border-border" aria-hidden="true">
            {ACTIVITY.filter((entry) => entry.day === day).map(({ id, action }) => (
              <Row key={id} className="min-h-11 items-center gap-x-4 py-2">
                <div className="w-16 shrink-0"><Skeleton className="h-3 w-12 motion-reduce:animate-none" /></div>
                <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1.5">
                  <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
                  <Skeleton className="h-3 w-2/5 motion-reduce:animate-none" />
                </div>
                {action && <Skeleton className="ml-auto h-5 w-24 motion-reduce:animate-none" />}
              </Row>
            ))}
          </ul>
        </div>
      ))}
    </li>
  );
}

function SettingsActivity() {
  const [state, setState] = useState<PreviewState>("filled");
  const [secret, setSecret] = useState<SecretKey | "all">("all");
  const [result, setResult] = useState<Result | "all">("all");
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const filtered = secret !== "all" || result !== "all";
  const visible = state === "filled" ? ACTIVITY.filter((entry) => (secret === "all" || entry.secret === secret) && (result === "all" || entry.result === result)) : [];
  const groupCount = state === "filled"
    ? filtered ? `${visible.length} of ${ACTIVITY.length} events` : `${ACTIVITY.length} events`
    : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <StateTabs label="Preview state" value={state} onChange={setState} options={[{ value: "filled", label: "Filled" }, { value: "empty", label: "Empty" }, { value: "loading", label: "Loading" }]} />
      <SettingsFrame className="h-auto">
        <LayoutSection>
          <Group title="Activity" count={groupCount}>
            <Row className="min-h-11 items-center py-2" aria-label="Activity filters">
              <ActivityFilter label="Filter by secret" value={secret} labels={SECRET_LABELS} onChange={setSecret} disabled={state !== "filled"} width="w-56 max-w-full" />
              <ActivityFilter label="Filter by result" value={result} labels={RESULT_LABELS} onChange={setResult} disabled={state !== "filled"} width="w-36 max-w-full" />
              {state === "filled" && filtered ? (
                <Button type="button" size="xs" variant="ghost" className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => { setSecret("all"); setResult("all"); }}>
                  Clear filters
                </Button>
              ) : null}
            </Row>
            {state === "loading" ? <ActivitySkeleton /> : visible.length === 0 ? (
              <Row className="items-center justify-between" aria-live="polite">
                <span className="text-sm text-muted-foreground">{state === "empty" ? "No private values have been used yet." : "No activity matches these filters."}</span>
                {state === "filled" && <Button type="button" size="xs" variant="outline" onClick={() => { setSecret("all"); setResult("all"); }}>Clear filters</Button>}
              </Row>
            ) : DAYS.map((day, index) => {
              const entries = visible.filter((entry) => entry.day === day);
              if (!entries.length) return null;
              return (
                <li key={day}>
                  <div className={index > 0 ? "flex items-baseline justify-between border-b border-border pt-4 pb-1.5" : "flex items-baseline justify-between border-b border-border pt-2.5 pb-1.5"}>
                    <h4 className="text-xs font-medium text-muted-foreground">{day}</h4>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {entries.length} {entries.length === 1 ? "event" : "events"}
                    </span>
                  </div>
                  <ul className="divide-y divide-border" aria-label={day}>
                    {entries.map((entry) => {
                      const key = entry.action?.key;
                      return <ActivityRow key={entry.id} entry={entry} changed={key !== undefined && !!changes[key]} onChange={() => { if (key !== undefined) setChanges((previous) => ({ ...previous, [key]: !previous[key] })); }} />;
                    })}
                  </ul>
                </li>
              );
            })}
          </Group>
        </LayoutSection>
      </SettingsFrame>
      <Notes items={[
        "Activity replaces Recent fills and records who allowed or blocked each attempt.",
        "Stopping an approval or asking next time changes future uses, not what already happened.",
        "When prompts stay quiet, Activity still shows every use. No secret value is ever shown.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "settings-activity",
  group: "Settings",
  title: "Activity",
  summary: "Every use of a secret, who allowed it, and a way to change the answer.",
  built: true,
  Component: SettingsActivity,
});
