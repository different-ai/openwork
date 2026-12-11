import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

import { defineCase } from "../case";
import { MemberTabs, Notes, PolicyTabs, Stage, type MemberName } from "../kit/case-layout";
import { SecretUseCard } from "../kit/secret-use-card";
import {
  AskDial, Group, LayoutSection, LayoutSectionItemDescription, LayoutSectionItemTitle,
  Row, RowText, SettingsFrame,
} from "../kit/settings-kit";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, FIRST_USE, MEMBERS, POLICIES, SECRETS, orgBound, resolve,
  type MemberDial, type OfferScope, type PolicyName, type Use,
} from "../model";

const ASK_LABEL = "Ask before using a private value";
const PASTE_LABEL = "Paste values into the card";
const COMMANDS_LABEL = "Let the agent name commands that print a value";
const YOU = { layer: "member", name: "You" } as const;
const SCOPE_STATE: Record<OfferScope, string> = {
  once: "Asked every time.",
  chat: "Asked once per chat.",
  workspace: "Asked once, then remembered.",
};

const PASTED_USE: Use = {
  ...FIRST_USE,
  secrets: [{ ...SECRETS.freestyle, source: { kind: "paste" } }],
};

type Preferences = { dial: MemberDial; paste: boolean; commands: boolean };

function SettingsDial() {
  const [policyName, setPolicyName] = useState<PolicyName>("open");
  const [memberName, setMemberName] = useState<MemberName>("maya");
  const [preferences, setPreferences] = useState<Partial<Record<MemberName, Preferences>>>({});
  const [pasted, setPasted] = useState(false);
  const [answer, setAnswer] = useState<OfferScope | "deny" | null>(null);

  const fixture = MEMBERS[memberName];
  const settings = preferences[memberName] ?? { dial: fixture.dial, paste: true, commands: true };
  const member = { ...fixture, dial: settings.dial };
  const policy = POLICIES[policyName];
  const bound = orgBound(policy, member, FIRST_USE);
  const firstOutcome = resolve({ policy, member, chat: CHAT, use: FIRST_USE });
  const usePasted = pasted && settings.paste && firstOutcome.result !== "blocked";
  const previewUse = usePasted ? PASTED_USE : FIRST_USE;
  const outcome = usePasted ? resolve({ policy, member, chat: CHAT, use: previewUse }) : firstOutcome;
  const cappedByOrg = settings.dial === "remember" && firstOutcome.suggested !== "workspace";
  const stateLine = bound.dial === "blocked"
    ? null
    : bound.dial === "ask_every_time"
      ? `Asked every time. Set by ${bound.by.name}.`
      : `${SCOPE_STATE[firstOutcome.suggested]} ${cappedByOrg ? `Set by ${bound.by.name}.` : "Set by you."}`;

  function replay() {
    setPasted(false);
    setAnswer(null);
  }

  function updatePreferences(change: Partial<Preferences>) {
    setPreferences((current) => ({ ...current, [memberName]: { ...settings, ...change } }));
    replay();
  }

  const previewHint = answer !== null ? (
    <Button type="button" variant="ghost" size="xs" onClick={replay}>Replay</Button>
  ) : outcome.result === "blocked" ? null : outcome.result === "auto" ? (
    <span>{`${outcome.by.name} allows this without asking`}</span>
  ) : usePasted && settings.commands ? (
    <Button type="button" variant="ghost" size="xs" onClick={replay}>Preview with command</Button>
  ) : settings.paste && !usePasted ? (
    <Button type="button" variant="ghost" size="xs" onClick={() => setPasted(true)}>Preview with pasted value</Button>
  ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PolicyTabs value={policyName} onChange={(next) => { setPolicyName(next); replay(); }} />
      <MemberTabs value={memberName} onChange={(next) => { setMemberName(next); replay(); }} />
      <SettingsFrame className="h-auto">
        <LayoutSection>
          <Group title="Private values">
            <Row className="items-center">
              <RowText>
                <LayoutSectionItemTitle>{ASK_LABEL}</LayoutSectionItemTitle>
                {stateLine ? <LayoutSectionItemDescription aria-live="polite">{stateLine}</LayoutSectionItemDescription> : null}
              </RowText>
              <AskDial
                aria-label={ASK_LABEL}
                value={settings.dial}
                onChange={bound.dial === "ask_every_time" || bound.dial === "blocked" ? undefined : (dial) => updatePreferences({ dial })}
                bound={bound.dial}
                boundBy={bound.by}
              />
            </Row>
            <Row className="items-center">
              <RowText><LayoutSectionItemTitle>{PASTE_LABEL}</LayoutSectionItemTitle></RowText>
              <Switch aria-label={PASTE_LABEL} checked={settings.paste} onCheckedChange={(paste) => updatePreferences({ paste })} className="ml-auto shrink-0" />
            </Row>
            <Row className="items-center">
              <RowText><LayoutSectionItemTitle>{COMMANDS_LABEL}</LayoutSectionItemTitle></RowText>
              <Switch aria-label={COMMANDS_LABEL} checked={settings.commands} onCheckedChange={(commands) => updatePreferences({ commands })} className="ml-auto shrink-0" />
            </Row>
          </Group>
          <Stage label="First use preview" hint={previewHint} className="pt-2">
            {outcome.result === "blocked" ? (
              <div className="py-1">
                <UseReceipt use={previewUse} state="blocked" by={outcome.by} />
              </div>
            ) : !settings.commands && !usePasted ? (
              <div className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm text-muted-foreground">
                <span role="status">Commands that print a private value are turned off.</span>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="xs" onClick={() => updatePreferences({ commands: true })}>Turn back on</Button>
                </div>
              </div>
            ) : answer !== null ? (
              <div className="py-1">
                <UseReceipt use={previewUse} state={answer === "deny" ? "declined" : "approved"} by={YOU} scope={answer === "deny" ? undefined : answer} />
              </div>
            ) : outcome.result === "auto" ? (
              <div className="py-1">
                <UseReceipt use={previewUse} state="used" by={outcome.by} />
              </div>
            ) : (
              <SecretUseCard
                use={previewUse}
                outcome={outcome}
                onAnswer={setAnswer}
              />
            )}
          </Stage>
        </LayoutSection>
      </SettingsFrame>
      <Notes items={[
        "Ask every time makes a one-time approval the default.",
        "Ask once per chat makes approval for this chat the default.",
        "Ask once, then remember makes approval across chats the default.",
        "Organization and team limits stay visible on the same control.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "settings-dial",
  group: "Settings",
  title: "Your own default",
  summary: "One control for how often the person wants to be asked, inside what their organization allows.",
  built: true,
  Component: SettingsDial,
});
