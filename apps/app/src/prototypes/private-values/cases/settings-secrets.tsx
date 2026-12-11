import { useState } from "react";
import { ChevronRight, Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { Group, LayoutSection, OrganizationSet, Row, SettingsFrame } from "../kit/settings-kit";
import {
  CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, grantPlace, host, orgBound, resolve, sourceLabel,
  type Chat, type Grant, type Member, type Place, type Secret,
} from "../model";

const POLICY = POLICIES.trusting;
const SCENARIOS = {
  many: { member: MEMBERS.maya, label: "Maya: Personal and team" },
  empty: { member: MEMBERS.omar, label: "Omar: No secrets" },
  team: { member: MEMBERS.maya, label: "Maya: Team only" },
};
type Scenario = keyof typeof SCENARIOS;

const INVENTORY: { secret: Secret; places: Place[] }[] = [
  { secret: SECRETS.freestyle, places: [PLACES.summarize, PLACES.freestyleApi, PLACES.unknownApi] },
  { secret: SECRETS.daytona, places: [PLACES.deploy, PLACES.freestyleApi] },
  { secret: SECRETS.github, places: [PLACES.deploy] },
  { secret: SECRETS.gemini, places: [PLACES.deploy] },
  { secret: SECRETS.payroll, places: [PLACES.payrollPage] },
  { secret: SECRETS.stripeLive, places: [PLACES.stripeApi] },
];
const PERSONAL_GRANTS: Grant[] = [
  ...grantFor({ secrets: [SECRETS.github], place: PLACES.deploy }, "workspace", CHAT),
  ...grantFor({ secrets: [SECRETS.gemini], place: PLACES.deploy }, "workspace", CHAT),
  ...grantFor({ secrets: [SECRETS.freestyle], place: PLACES.unknownApi }, "chat", CHAT),
  ...grantFor({ secrets: [SECRETS.payroll], place: PLACES.payrollPage }, "chat", CHAT),
];

function routeFor(secret: Secret, place: Place, member: Member, chat: Chat) {
  const use = { secrets: [secret], place };
  return { place, bound: orgBound(POLICY, member, use), outcome: resolve({ policy: POLICY, member, chat, use }) };
}
type Route = ReturnType<typeof routeFor>;

function placeLabel(place: Place) {
  return place.kind === "program" ? "Any command in this workspace" : host(place.url);
}

function approvalSummary(routes: Route[], askAnyway: boolean) {
  const approvals = routes.filter(({ outcome }) => outcome.result === "auto");
  if (approvals.length === 0) {
    const { bound, outcome } = routes[0];
    if (outcome.result === "blocked") return `Blocked by ${bound.by.name}`;
    if (bound.dial === "ask_every_time") return `Asked every time by ${bound.by.name}`;
    return askAnyway ? "Asked every time" : "Asks next time";
  }

  const always = approvals.filter(({ outcome }) => outcome.by.layer !== "chat");
  const inChat = approvals.filter(({ outcome }) => outcome.by.layer === "chat");
  const format = (items: Route[], duration: string) => items.length
    ? `${items.map(({ place }) => items.length > 1 && place.kind === "program" ? "Programs in this workspace" : placeLabel(place)).join(" and ")}, ${duration}`
    : null;
  return [format(always, "always"), format(inChat, "this chat")].filter(Boolean).join("; ");
}

const ASK_CHOICES = [
  { value: "default", label: "Follow my default" },
  { value: "always", label: "Ask every time" },
] as const;

function SecretRow({ secret, routes, askAnyway, onAskChange, stagedGrants, stopped, onStoppedChange, defaultOpen }: {
  secret: Secret;
  routes: Route[];
  askAnyway: boolean;
  onAskChange: (next: boolean) => void;
  stagedGrants: Grant[];
  stopped: string[];
  onStoppedChange: (id: string, stop: boolean) => void;
  defaultOpen: boolean;
}) {
  const choiceLocked = routes.every(({ bound }) => bound.dial === "blocked" || bound.dial === "ask_every_time" || (bound.dial === "pre_approved" && bound.locked));
  const lockedByPolicy = routes.every(({ bound }) => bound.locked || bound.dial === "blocked" || bound.dial === "ask_every_time");
  const lockOwner = routes[0].bound.by.name;
  const askingRequired = choiceLocked && routes.every(({ bound }) => bound.dial === "ask_every_time");
  const source = sourceLabel(secret);
  const isIdentifier = /^[A-Z0-9_]+$/.test(secret.name);

  const selectControl = (
    <Select
      items={ASK_CHOICES}
      value={askAnyway || askingRequired ? "always" : "default"}
      disabled={choiceLocked}
      onValueChange={(value) => { if (value) onAskChange(value === "always"); }}
    >
      <SelectTrigger
        aria-label={`When to ask for ${secret.name}${choiceLocked ? `. Set by ${lockOwner}` : ""}`}
        size="sm"
        className={choiceLocked
          ? "ml-auto w-44 max-w-full bg-muted/40 text-xs text-muted-foreground disabled:cursor-not-allowed disabled:opacity-100"
          : "ml-auto w-44 max-w-full text-xs"}
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {choiceLocked ? <Lock aria-hidden strokeWidth={1.5} className="size-3 shrink-0 text-muted-foreground" /> : null}
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent align="end">
        {ASK_CHOICES.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <Row className="block py-0">
      <Collapsible defaultOpen={defaultOpen}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
          <CollapsibleTrigger className="group -ml-2 flex min-h-10 min-w-0 flex-1 basis-56 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40">
            <ChevronRight aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[panel-open]:rotate-90 motion-reduce:transition-none" />
            <span className="flex min-w-0 flex-col gap-0.5 py-1">
              <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className={isIdentifier ? "break-all font-mono font-medium" : "font-medium"}>{secret.name}</span>
                <span className="text-xs text-muted-foreground">{source[0].toUpperCase() + source.slice(1)}</span>
              </span>
              <span className="flex items-center gap-1 break-words text-xs text-muted-foreground" aria-live="polite">
                {lockedByPolicy ? <Lock aria-hidden strokeWidth={1.5} className="size-3 shrink-0" /> : null}
                {approvalSummary(routes, askAnyway)}
              </span>
            </span>
          </CollapsibleTrigger>
          {choiceLocked ? (
            <Tooltip>
              <TooltipTrigger render={<span className="ml-auto inline-flex max-w-full" />}>{selectControl}</TooltipTrigger>
              <TooltipContent>Set by {lockOwner}</TooltipContent>
            </Tooltip>
          ) : selectControl}
        </div>
        <CollapsibleContent className="pb-1.5 pl-6">
          <ul className="divide-y divide-border border-t border-border">
            {routes.map(({ place, bound, outcome }) => {
              const route = grantPlace(place);
              const grant = stagedGrants.find((entry) => entry.place === route);
              const wasStopped = grant && stopped.includes(grant.id);
              const teamAllowed = bound.by.layer === "team" && bound.dial === "pre_approved";
              const asksEveryTime = bound.dial === "ask_every_time" || askAnyway;
              const youAllowed = outcome.result === "auto" && (outcome.by.layer === "member" || outcome.by.layer === "chat");

              return (
                <li key={route} className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-[13px]">
                  <span className={place.kind === "program" ? "min-w-0 flex-1 basis-36 break-words" : "min-w-0 flex-1 basis-36 break-words font-mono"}>
                    {placeLabel(place)}
                  </span>
                  <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2.5">
                    {wasStopped ? (
                      <>
                        <span role="status" className="text-xs text-muted-foreground">Stopped just now</span>
                        <Button type="button" size="xs" variant="ghost" className="font-medium text-foreground" onClick={() => onStoppedChange(grant.id, false)}>Undo</Button>
                      </>
                    ) : grant ? (
                      <>
                        <span className="text-xs text-muted-foreground">
                          {youAllowed ? (grant.scope === "chat" ? "Allowed by you, this chat" : "Allowed by you, always") : "Paused (asked every time)"}
                        </span>
                        <Button type="button" size="xs" variant="outline" aria-label={`Stop allowing ${secret.name} for ${placeLabel(place)}`} onClick={() => onStoppedChange(grant.id, true)}>Stop allowing</Button>
                      </>
                    ) : outcome.result === "blocked" ? (
                      <OrganizationSet>Blocked by {bound.by.name}</OrganizationSet>
                    ) : bound.dial === "ask_every_time" ? (
                      <OrganizationSet>Asked every time by {bound.by.name}</OrganizationSet>
                    ) : teamAllowed ? (
                      <>
                        {outcome.result === "ask" ? <span className="text-xs text-muted-foreground">Asked every time</span> : null}
                        <OrganizationSet>Allowed by {bound.by.name}</OrganizationSet>
                      </>
                    ) : bound.locked ? (
                      <OrganizationSet>Set by {bound.by.name}</OrganizationSet>
                    ) : (
                      <span className="text-xs text-muted-foreground">{asksEveryTime ? "Asked every time" : "Asks next time"}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </Row>
  );
}

function SecretsSettings({ scenario }: { scenario: Scenario }) {
  const [stopped, setStopped] = useState<string[]>([]);
  const [askAnyway, setAskAnyway] = useState<string[]>([]);
  const originalMember = SCENARIOS[scenario].member;
  const stagedGrants = scenario === "many" ? PERSONAL_GRANTS : [];
  const grants = stagedGrants.filter(({ id }) => !stopped.includes(id));
  const member: Member = { ...originalMember, askAnyway, grants: grants.filter(({ scope }) => scope === "workspace") };
  const chat: Chat = { ...CHAT, grants: grants.filter(({ scope }) => scope === "chat") };
  const entries = INVENTORY.map(({ secret, places }) => ({
    secret,
    routes: places.map((place) => routeFor(secret, place, member, chat)).filter(({ bound }) => (
      scenario === "many" || (bound.by.layer === "team" && bound.dial === "pre_approved")
    )),
  })).filter(({ routes }) => routes.length > 0);

  return (
    <SettingsFrame className="h-[min(46rem,80vh)]">
      <LayoutSection>
        <Group title="Secrets the agent can use" count={`${entries.length} ${entries.length === 1 ? "secret" : "secrets"}`}>
          {entries.length === 0 ? (
            <Row className="items-center text-sm text-muted-foreground">No secrets yet. The agent asks the first time it needs one.</Row>
          ) : entries.map(({ secret, routes }, index) => (
            <SecretRow
              key={secret.id}
              secret={secret}
              routes={routes}
              askAnyway={askAnyway.includes(secret.id)}
              onAskChange={(ask) => setAskAnyway((current) => ask ? [...current, secret.id] : current.filter((id) => id !== secret.id))}
              stagedGrants={stagedGrants.filter(({ secretId }) => secretId === secret.id)}
              stopped={stopped}
              onStoppedChange={(id, stop) => setStopped((current) => stop ? [...current, id] : current.filter((entry) => entry !== id))}
              defaultOpen={index === 0}
            />
          ))}
        </Group>
      </LayoutSection>
    </SettingsFrame>
  );
}

function SettingsSecrets() {
  const [scenario, setScenario] = useState<Scenario>("many");
  const [resetKey, setResetKey] = useState(0);

  return (
    <div className="flex flex-col gap-4">
      <StateTabs label="Signed in as" value={scenario} onChange={setScenario} options={[
        { value: "many", label: SCENARIOS.many.label },
        { value: "empty", label: SCENARIOS.empty.label },
        { value: "team", label: SCENARIOS.team.label },
      ]} />
      <Stage label="Proposed" hint={scenario !== "empty" ? <Button type="button" size="xs" variant="ghost" onClick={() => setResetKey((count) => count + 1)}>Reset preview</Button> : undefined}>
        <SecretsSettings key={`${scenario}-${resetKey}`} scenario={scenario} />
      </Stage>
      <Notes items={[
        "Approvals are listed by secret, not by command line.",
        "Personal and team approvals appear together, labeled by who set them.",
        "You can stop your own approvals here and undo the change in place.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "settings-secrets",
  group: "Settings",
  title: "Secrets the agent can use",
  summary: "One list, one row per secret, replacing four separate lists.",
  built: true,
  Component: SettingsSecrets,
});
