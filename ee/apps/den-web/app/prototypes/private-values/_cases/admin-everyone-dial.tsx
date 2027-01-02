"use client";

import { Lock } from "lucide-react";
import { useId, useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenSwitch } from "../../../(den)/_components/ui/switch";
import { SettingRow } from "../../../(den)/dashboard/_components/scoped-setting";
import { Notes, Stage } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { PolicyDialRow } from "../_kit/policy-dial";
import { TryRequest } from "../_kit/try-request";
import { defineCase } from "../case";
import { DIAL_MEANS, FIRST_USE, MEMBERS, PLACES, POLICIES, orgBound, type Dial, type OrgPolicy } from "../model";

const DIAL_ROWS = [
  { place: "programs", label: "Give private values to programs", sample: PLACES.summarize },
  { place: "sites", label: "Send private values in requests", sample: PLACES.freestyleApi },
  { place: "pages", label: "Fill private values on websites", sample: PLACES.payrollPage },
] as const;

const SWITCH_ROWS = [
  { key: "paste", label: "Paste private values in the chat" },
  { key: "terminal", label: "Let the agent run its private-value programs in its own terminal" },
] as const;

type PlaceKey = (typeof DIAL_ROWS)[number]["place"];
type Settings = {
  dials: Record<PlaceKey, { dial: Dial; locked: boolean }>;
  paste: boolean;
  terminal: boolean;
};

function initialDial(place: PlaceKey) {
  const sample = DIAL_ROWS.find((row) => row.place === place)?.sample ?? PLACES.summarize;
  const { dial, locked } = orgBound(POLICIES.balanced, MEMBERS.maya, { ...FIRST_USE, place: sample });
  return { dial, locked };
}

const INITIAL: Settings = {
  dials: { programs: initialDial("programs"), sites: initialDial("sites"), pages: initialDial("pages") },
  paste: true,
  terminal: false,
};

const LOCKED_MEANS: Record<Dial, string> = {
  blocked: "Blocked before members are asked. Teams can’t loosen this.",
  ask_every_time: "Asks before every use. Locked — teams can’t loosen this.",
  member_chat: "One chat at most. Locked — teams can’t loosen this.",
  member_always: "Members decide. Locked — teams can’t loosen this.",
  pre_approved: "Runs without asking. Locked — members can’t opt into prompts.",
};

function rowState(dial: Dial, locked: boolean, owner: string) {
  if (locked) {
    return (
      <span className="inline-flex items-center gap-1">
        <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        {LOCKED_MEANS[dial]}
      </span>
    );
  }
  if (dial === "blocked") {
    return (
      <span className="inline-flex items-center gap-1">
        <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        Blocked by {owner} before members are asked.
      </span>
    );
  }
  return DIAL_MEANS[dial];
}

function EveryoneDialCase() {
  const id = useId();
  const [draft, setDraft] = useState(INITIAL);
  const [saved, setSaved] = useState(INITIAL);
  const [previousSave, setPreviousSave] = useState<Settings | null>(null);
  const [replay, setReplay] = useState(0);
  const changes = DIAL_ROWS.filter(({ place }) => (
    draft.dials[place].dial !== saved.dials[place].dial || draft.dials[place].locked !== saved.dials[place].locked
  )).length + SWITCH_ROWS.filter(({ key }) => draft[key] !== saved[key]).length;
  const policy: OrgPolicy = {
    ...POLICIES.open,
    everyone: DIAL_ROWS.map(({ place }) => ({ id: `everyone-${place}`, secret: "*", place, ...draft.dials[place] })),
  };

  function changeRule(place: PlaceKey, patch: Partial<Settings["dials"][PlaceKey]>) {
    setDraft((current) => ({ ...current, dials: { ...current.dials, [place]: { ...current.dials[place], ...patch } } }));
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Proposed" hint={
        <DenButton variant="ghost" size="xs" onClick={() => {
          setDraft(INITIAL);
          setSaved(INITIAL);
          setPreviousSave(null);
          setReplay((value) => value + 1);
        }}>Replay case</DenButton>
      }>
        <DenFrame scope="everyone" tab="Private values" dirty={changes > 0}
          dirtyLabel={`${changes} ${changes === 1 ? "change" : "changes"}`}
          onDiscard={() => setDraft(saved)}
          onSave={() => {
            setPreviousSave(saved);
            setSaved(draft);
          }}
          saved={previousSave ? "Saved just now" : undefined}
          onUndo={previousSave ? () => {
            setSaved(previousSave);
            setDraft(previousSave);
            setPreviousSave(null);
          } : undefined}
        >
          <div className="divide-y divide-[var(--dls-border)]">
            {DIAL_ROWS.map(({ place, label, sample }) => {
              const bound = orgBound(policy, MEMBERS.maya, { ...FIRST_USE, place: sample });
              return (
                <PolicyDialRow key={place} label={label} value={bound.dial} locked={bound.locked}
                  state={rowState(bound.dial, bound.locked, bound.by.name)}
                  onChange={(dial) => { if (dial) changeRule(place, { dial }); }}
                  onLockedChange={(locked) => changeRule(place, { locked })}
                  testId={`everyone-dial-${place}`}
                />
              );
            })}
            {SWITCH_ROWS.map(({ key, label }) => (
              <SettingRow key={key} label={label} labelId={`${id}-${key}`} flush>
                <DenSwitch aria-label={label} checked={draft[key]}
                  onChange={(checked) => setDraft((current) => ({ ...current, [key]: checked }))} />
              </SettingRow>
            ))}
          </div>
          <div className="mt-5">
            <TryRequest key={replay} policy={policy} />
          </div>
        </DenFrame>
      </Stage>
      <Notes items={[
        "Programs, requests, and browser fills share the same five steps — from Blocked to Allow without asking.",
        "Everyone sets sensible defaults and can lock any row so teams and members can’t bend it.",
        "The request preview updates live so you can check what members experience before saving.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-everyone-dial",
  group: "Rules",
  title: "Everyone's rules",
  summary: "One dial per kind of place, from Blocked to Don't ask.",
  built: true,
  Component: EveryoneDialCase,
});
