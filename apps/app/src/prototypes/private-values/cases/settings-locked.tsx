import { AlertCircle, Check } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

import { defineCase } from "../case";
import { Notes, StateTabs } from "../kit/case-layout";
import {
  AskDial, Group, LayoutSection, LayoutSectionItemDescription, LayoutSectionItemTitle,
  OrganizationSet, Row, RowText, SettingsFrame,
} from "../kit/settings-kit";
import {
  CHAT, MEMBERS, PLACES, POLICIES, POLICY_LABEL, SECRETS, host, orgBound, placeMatches, resolve, secretMatches,
  type Bound, type Dial, type Member, type MemberDial, type OrgPolicy, type PolicyName, type Use,
} from "../model";

type Scene = "open" | "balanced" | "maya" | "sam" | "locked" | "unverified";

const SCENES: Array<{ value: Scene; label: string }> = [
  { value: "open", label: POLICY_LABEL.open },
  { value: "balanced", label: POLICY_LABEL.balanced },
  { value: "maya", label: "Trusted sources for Maya" },
  { value: "sam", label: "Trusted sources for Sam" },
  { value: "locked", label: POLICY_LABEL.locked },
  { value: "unverified", label: "Couldn't check" },
];

const POLICY_FOR_SCENE: Record<Scene, PolicyName> = {
  open: "open",
  balanced: "balanced",
  maya: "trusting",
  sam: "trusting",
  locked: "locked",
  unverified: "balanced",
};

const DIAL_TITLE = "Ask before using private values on sites";
const WEBSITE_USE: Use = { secrets: [SECRETS.gemini], place: PLACES.unknownApi };
const PROGRAM_USE: Use = { secrets: [SECRETS.github], place: PLACES.summarize };
const PRODUCTION_USE: Use = { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi };

const RULE_STATE: Record<Dial, string> = {
  blocked: "Blocked",
  ask_every_time: "Asked every time",
  member_chat: "Approvals last one chat at most",
  member_always: "You decide",
  pre_approved: "Allowed without asking",
};

function organizationAllowances(policy: OrgPolicy, member: Member) {
  return policy.teams.filter((team) => member.teamIds.includes(team.id)).flatMap((team) =>
    team.rules.flatMap((rule) => {
      if (rule.dial !== "pre_approved") return [];
      const place = [PLACES.summarize, PLACES.freestyleApi].find((candidate) => placeMatches(rule.place, candidate));
      if (!place) return [];
      const secrets = Object.values(SECRETS).filter((secret) => secretMatches(rule.secret, secret)
        && orgBound(policy, member, { secrets: [secret], place }).rule === rule);
      if (secrets.length === 0) return [];
      const use: Use = { secrets, place };
      const bound = orgBound(policy, member, use);
      const destination = place.kind === "program" ? "for commands" : `on ${host(place.url)}`;
      const source = rule.note?.replace(/\.$/, "") ?? "Private values";
      return [{ id: rule.id, title: `${source}, ${destination}`, use, bound }];
    }),
  );
}

function isBounded(bound: Bound) {
  return bound.rule !== null && (bound.locked || bound.dial !== "member_always");
}

function AllowanceRow({ id, title, bound, asks, readOnly, onToggle }: {
  id: string;
  title: string;
  bound: Bound;
  asks: boolean;
  readOnly: boolean;
  onToggle: (next: boolean) => void;
}) {
  const switchId = useId();
  return (
    <Row key={id} className="items-center">
      <RowText>
        <LayoutSectionItemTitle>{title}</LayoutSectionItemTitle>
        <LayoutSectionItemDescription aria-live="polite">
          {asks ? "Asked every time. Set by you." : `Allowed without asking. Set by ${bound.by.name}.`}
        </LayoutSectionItemDescription>
      </RowText>
      <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-3 text-sm">
        {bound.locked ? <OrganizationSet>Set by {bound.by.name}</OrganizationSet> : null}
        <div className="flex items-center gap-2.5">
          <label htmlFor={switchId} className={bound.locked || readOnly ? "text-xs text-muted-foreground" : "cursor-pointer text-xs text-muted-foreground"}>
            Ask me anyway
          </label>
          <Switch
            id={switchId}
            aria-label={`Ask me anyway: ${title}`}
            checked={asks}
            disabled={readOnly || bound.locked}
            size="sm"
            onCheckedChange={onToggle}
          />
        </div>
      </div>
    </Row>
  );
}

function SettingsLocked() {
  const [scene, setScene] = useState<Scene>("balanced");
  const [dialByMember, setDialByMember] = useState<Record<string, MemberDial>>({});
  const [askByRoute, setAskByRoute] = useState<Record<string, boolean>>({});
  const [requests, setRequests] = useState<Record<string, boolean>>({});
  const [checkedNow, setCheckedNow] = useState(false);

  const policy = POLICIES[POLICY_FOR_SCENE[scene]];
  const fixture = scene === "sam" ? MEMBERS.sam : MEMBERS.maya;
  const member: Member = { ...fixture, dial: dialByMember[fixture.id] ?? fixture.dial };
  const websiteBound = orgBound(policy, member, WEBSITE_USE);
  const productionBound = orgBound(policy, member, PRODUCTION_USE);
  const programBound = orgBound(policy, member, PROGRAM_USE);
  const programsBlocked = resolve({ policy, member, chat: CHAT, use: PROGRAM_USE }).result === "blocked";
  const requestKey = `${member.id}:${programBound.rule?.id}`;
  const readOnly = scene === "unverified";
  const allowances = organizationAllowances(policy, member);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <StateTabs label="Organization rules" value={scene} options={SCENES} onChange={(next) => {
        setScene(next);
        setCheckedNow(false);
      }} />
      <SettingsFrame className="h-auto">
        <LayoutSection>
          {readOnly || checkedNow ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3 text-sm">
              <div role="status" className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                {readOnly ? (
                  <>
                    <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
                      <AlertCircle aria-hidden strokeWidth={1.5} className="size-4 shrink-0" />
                      Couldn't check organization rules
                    </span>
                    <span className="text-xs text-muted-foreground">Showing last known rules from 12 min ago.</span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Check aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0" />
                    Organization rules checked just now
                  </span>
                )}
              </div>
              {readOnly ? (
                <Button type="button" size="xs" variant="outline" onClick={() => {
                  setScene("balanced");
                  setCheckedNow(true);
                }}>Try again</Button>
              ) : null}
            </div>
          ) : null}
          <Group title="Private values">
            <Row className="items-center">
              <RowText><LayoutSectionItemTitle>{DIAL_TITLE}</LayoutSectionItemTitle></RowText>
              <fieldset disabled={readOnly || websiteBound.locked} className="ml-auto min-w-0 max-w-full">
                <AskDial aria-label={DIAL_TITLE} value={member.dial} bound={websiteBound.dial} boundBy={websiteBound.by}
                  onChange={(dial) => setDialByMember((current) => ({ ...current, [member.id]: dial }))} />
              </fieldset>
            </Row>
            <Row className="items-center">
              <RowText><LayoutSectionItemTitle>Production secrets</LayoutSectionItemTitle></RowText>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span>{RULE_STATE[productionBound.dial]}</span>
                {isBounded(productionBound) ? <OrganizationSet>Set by {productionBound.by.name}</OrganizationSet> : null}
              </div>
            </Row>
            <Row className="items-center">
              <RowText>
                <LayoutSectionItemTitle>Giving private values to programs</LayoutSectionItemTitle>
              </RowText>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span>{RULE_STATE[programBound.dial]}</span>
                {isBounded(programBound) ? (
                  <OrganizationSet>Set by {programBound.by.name}</OrganizationSet>
                ) : programBound.rule !== null ? (
                  <span className="text-xs text-muted-foreground">Allowed by {programBound.by.name}</span>
                ) : null}
                {programsBlocked ? requests[requestKey] ? (
                  <div className="flex items-center gap-1 text-xs">
                    <span role="status">Requested today</span>
                    <span aria-hidden="true">·</span>
                    <Button type="button" size="xs" variant="ghost" className="px-1.5 font-medium text-foreground" onClick={() => setRequests((current) => ({ ...current, [requestKey]: false }))}>Undo</Button>
                  </div>
                ) : (
                  <Button type="button" size="xs" variant="outline" disabled={readOnly} onClick={() => setRequests((current) => ({ ...current, [requestKey]: true }))}>Request access</Button>
                ) : null}
              </div>
            </Row>
          </Group>
          {allowances.length > 0 ? (
            <Group title="Allowed by your organization">
              {allowances.map(({ id, title, use, bound }) => {
                const key = `${member.id}:${id}`;
                const askAnyway = askByRoute[key] ? use.secrets.map((secret) => secret.id) : member.askAnyway;
                const asks = resolve({ policy, member: { ...member, askAnyway }, chat: CHAT, use }).result === "ask";
                return (
                  <AllowanceRow
                    key={id}
                    id={id}
                    title={title}
                    bound={bound}
                    asks={asks}
                    readOnly={readOnly}
                    onToggle={(next) => setAskByRoute((current) => ({ ...current, [key]: next }))}
                  />
                );
              })}
            </Group>
          ) : null}
        </LayoutSection>
      </SettingsFrame>
      <Notes items={[
        "Choices stay visible even when the organization locks them.",
        "A block is a rule, not a failure.",
        "Every lock names who set it.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "settings-locked",
  group: "Settings",
  title: "What the organization set",
  summary: "Every bound from the organization is visible in Settings, with who set it.",
  built: true,
  Component: SettingsLocked,
});
