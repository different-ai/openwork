"use client";

import { ArrowDown, ArrowRight, ArrowUp, Lock, Plus, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenInput } from "../../../(den)/_components/ui/input";
import { DenNotice } from "../../../(den)/_components/ui/notice";
import { DenSelect } from "../../../(den)/_components/ui/select";
import { ItemPanel } from "../../../(den)/dashboard/_components/item-list";
import { DIAL_LABEL, DIALS, POLICIES, SECRETS, TEAMS, host, type Dial, type Rule } from "../model";
import { Stage } from "./case-layout";
import type { RouteRuleListProps } from "./contracts";

type Suggestions = NonNullable<RouteRuleListProps["suggestions"]>;

const broadRouteError = "Too broad. Name a secret source or a specific place before allowing without asking.";
const quietText = "text-[12px] leading-4 text-[var(--dls-text-secondary)]";
const rowLayout = "grid min-h-12 grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 py-2 @min-[38rem]:grid-cols-[minmax(0,1.1fr)_minmax(8rem,0.65fr)_15.5rem_5.25rem]";
const iconButton = "w-7! px-0! hover:bg-[var(--dls-hover)] disabled:opacity-35!";

function sourceName(rule: Rule, suggestions: Suggestions) {
  if (rule.secret === "*") return "Any secret";
  if (rule.secret.startsWith("store:")) return `Anything from ${rule.secret.slice(6)}`;
  return rule.note?.trim().replace(/\.$/, "") || suggestions.find(({ pattern }) => pattern === rule.secret)?.label;
}

function placeName(pattern: string) {
  if (pattern === "*") return "Any place";
  if (pattern === "programs") return "Programs";
  if (pattern === "requests") return "API requests";
  if (pattern === "sites") return "Any website or API";
  if (pattern === "pages") return "Pages in the browser";
  if (pattern.startsWith("program:")) return `Program ${pattern.slice(8).split(/\s+/)[0]?.split("/").at(-1) ?? pattern.slice(8)}`;
  if (pattern.startsWith("request:")) return `${pattern.slice(8)} (API)`;
  if (pattern.startsWith("site:")) return pattern.slice(5);
  if (pattern.startsWith("page:")) return `${pattern.slice(5)} (browser)`;
  return pattern;
}

function isHostPlace(pattern: string) {
  return pattern.startsWith("site:") || pattern.startsWith("request:") || pattern.startsWith("page:") || pattern.startsWith("program:");
}

function isTooBroad({ secret, place, dial }: Pick<Rule, "secret" | "place" | "dial">) {
  return secret === "*" && place === "*" && dial === "pre_approved";
}

function RouteDial({ value, label, onChange }: { value: Dial; label: string; onChange: (value: Dial) => void }) {
  return (
    <DenSelect size="sm" aria-label={label} value={value} onChange={(event) => {
      const dial = DIALS.find((candidate) => candidate === event.target.value);
      if (dial) onChange(dial);
    }}>
      {DIALS.map((dial) => <option key={dial} value={dial}>{DIAL_LABEL[dial]}</option>)}
    </DenSelect>
  );
}

function RouteRow({ rule, from, suggestions, actions }: {
  rule: Rule;
  from?: string;
  suggestions: Suggestions;
  actions?: {
    changeDial: (dial: Dial) => void;
    moveUp?: () => void;
    moveDown?: () => void;
    remove: () => void;
  };
}) {
  const [error, setError] = useState(false);
  const label = sourceName(rule, suggestions);
  const place = placeName(rule.place);
  const context = `${label ?? rule.secret}, for ${place.toLowerCase()}`;

  return (
    <div className={rowLayout}>
      <div className="min-w-0">
        {label ? <div className="break-words text-[13px] font-medium leading-5 text-[var(--dls-text-primary)]">{label}</div> : null}
        {rule.secret !== "*" ? (
          <code className={label ? `${quietText} mt-0.5 block break-all font-mono` : "block break-all font-mono text-[12px]"}>{rule.secret}</code>
        ) : null}
      </div>
      <div
        className={`col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 @min-[38rem]:col-start-2 @min-[38rem]:row-start-1 ${quietText}`}
        title={rule.place.startsWith("program:") ? rule.place.slice(8) : undefined}
      >
        <ArrowRight className="size-3 shrink-0 text-[var(--dls-text-secondary)]/65" strokeWidth={1.6} aria-hidden="true" />
        <span className={isHostPlace(rule.place) ? "min-w-0 break-all font-mono text-[12px] text-[var(--dls-text-primary)]" : "min-w-0 break-words text-[12px] text-[var(--dls-text-secondary)]"}>
          {place}
        </span>
      </div>
      <div className="col-start-2 row-span-2 row-start-1 flex min-w-0 flex-col items-end gap-1 text-right @min-[38rem]:col-start-3 @min-[38rem]:row-span-1">
        {actions ? (
          <div className="w-full min-w-0 max-w-48 @min-[38rem]:max-w-none">
            <RouteDial label={`Policy for ${context}`} value={rule.dial} onChange={(dial) => {
              const tooBroad = isTooBroad({ ...rule, dial });
              setError(tooBroad);
              if (!tooBroad && dial !== rule.dial) actions.changeDial(dial);
            }} />
          </div>
        ) : <span className="text-[13px] font-medium text-[var(--dls-text-primary)]">{DIAL_LABEL[rule.dial]}</span>}
        {from || rule.locked ? (
          <div className={`flex flex-wrap justify-end gap-x-2 gap-y-0.5 ${quietText}`}>
            {from ? <span>From {from}</span> : null}
            {rule.locked ? <span className="inline-flex items-center gap-1"><Lock size={12} strokeWidth={1.6} aria-hidden="true" />Locked</span> : null}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="col-span-2 flex justify-end gap-0.5 @min-[38rem]:col-span-1">
          <DenButton variant="ghost" size="sm" className={iconButton} icon={ArrowUp} aria-label="Move route up" title="Move route up" disabled={!actions.moveUp} onClick={actions.moveUp} />
          <DenButton variant="ghost" size="sm" className={iconButton} icon={ArrowDown} aria-label="Move route down" title="Move route down" disabled={!actions.moveDown} onClick={actions.moveDown} />
          <DenButton variant="ghost" size="sm" className={iconButton} icon={X} aria-label="Remove route" title="Remove route" onClick={actions.remove} />
        </div>
      ) : null}
      {actions && error ? <div className="col-span-full"><DenNotice presentation="inline" tone="error" icon={null} className="px-0!" message={broadRouteError} /></div> : null}
    </div>
  );
}

function AddRoute({ suggestions, onAdd, onCancel }: {
  suggestions: Suggestions;
  onAdd: (rule: Rule) => void;
  onCancel: () => void;
}) {
  const sourceId = useId();
  const placeId = useId();
  const errorId = useId();
  const [source, setSource] = useState("");
  const [placeType, setPlaceType] = useState("programs");
  const [website, setWebsite] = useState("");
  const [dial, setDial] = useState<Dial>("member_always");
  const [error, setError] = useState<string | null>(null);
  const lookup = source.trim().toLowerCase();
  const choices = suggestions.filter(({ pattern, label }) => (
    pattern !== source.trim() && (!lookup || pattern.toLowerCase().includes(lookup) || label.toLowerCase().includes(lookup))
  ));

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const secret = source.trim();
    if (!secret) {
      setError("Name a secret source.");
      return;
    }
    const hostname = host(website.trim().toLowerCase());
    if (placeType === "website" && (!hostname || !/^[a-z0-9*.-]+(?::\d+)?$/i.test(hostname) || !hostname.replace(/[*.:]/g, ""))) {
      setError("Enter a website host, such as api.freestyle.sh.");
      return;
    }
    const place = placeType === "website" ? `site:${hostname}` : placeType;
    if (isTooBroad({ secret, place, dial })) {
      setError(broadRouteError);
      return;
    }
    const note = suggestions.find(({ pattern }) => pattern === secret)?.label;
    onAdd({ id: `route-${crypto.randomUUID()}`, secret, place, dial, ...(note ? { note } : {}) });
  }

  return (
    <form onSubmit={add} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.stopPropagation();
        onCancel();
      }
    }} className="grid gap-2.5 rounded-xl border border-[var(--dls-border)] bg-[var(--dls-surface)] p-3 @min-[48rem]:grid-cols-[minmax(0,1fr)_10.5rem_15.5rem_auto] @min-[48rem]:items-start">
      <div className="min-w-0">
        <label htmlFor={sourceId} className={`mb-1 block ${quietText}`}>Source</label>
        <DenInput id={sourceId} autoFocus aria-label="Secret source" value={source} spellCheck={false} autoComplete="off" aria-describedby={error ? errorId : undefined}
          placeholder="Secret name, store:Infisical, or command" className="h-8! px-3! text-[13px]!"
          onChange={(event) => { setSource(event.target.value); setError(null); }} />
        {choices.length ? (
          <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Suggested sources">
            {choices.map(({ pattern, label }) => (
              <DenButton key={pattern} variant="ghost" size="xs" className="h-auto! min-h-6 rounded-md bg-[var(--dls-hover)]/70 px-2! py-0.5 text-left text-[11px] whitespace-normal text-[var(--dls-text-secondary)] hover:bg-[var(--dls-hover)] hover:text-[var(--dls-text-primary)]" title={pattern}
                onClick={() => {
                  setSource(pattern);
                  setError(null);
                  document.getElementById(sourceId)?.focus();
                }}>{label}</DenButton>
            ))}
          </div>
        ) : null}
      </div>
      <div className="min-w-0">
        <label htmlFor={placeId} className={`mb-1 block ${quietText}`}>Place</label>
        <DenSelect id={placeId} size="sm" aria-label="Place" value={placeType} onChange={(event) => { setPlaceType(event.target.value); setError(null); }}>
          <option value="programs">Programs</option>
          <option value="requests">API requests</option>
          <option value="sites">Any website or API</option>
          <option value="website">A specific website…</option>
          <option value="pages">Pages in the browser</option>
          <option value="*">Any place</option>
        </DenSelect>
        {placeType === "website" ? (
          <DenInput aria-label="Website host" value={website} placeholder="api.freestyle.sh" className="mt-2 h-8! px-3! text-[13px]!" spellCheck={false} autoComplete="off"
            onChange={(event) => { setWebsite(event.target.value); setError(null); }} />
        ) : null}
      </div>
      <div className="min-w-0">
        <span className={`mb-1 block ${quietText}`}>Policy</span>
        <RouteDial label="Route policy" value={dial} onChange={(value) => { setDial(value); setError(null); }} />
      </div>
      <div className="flex justify-end gap-1.5 @min-[48rem]:pt-5">
        <DenButton variant="ghost" size="sm" onClick={onCancel}>Cancel</DenButton>
        <DenButton type="submit" size="sm">Add route</DenButton>
      </div>
      {error ? <div id={errorId} className="col-span-full"><DenNotice presentation="inline" tone="error" icon={null} className="px-0!" message={error} /></div> : null}
    </form>
  );
}

export function RouteRuleList({ scopeName, rules, inherited = [], editable = true, onChange, suggestions = [] }: RouteRuleListProps) {
  const [adding, setAdding] = useState(false);
  const [removed, setRemoved] = useState<{ rule: Rule; index: number; nextId?: string; previousId?: string } | null>(null);
  const change = editable ? onChange : undefined;
  const pendingUndo = change && removed && !rules.some(({ id }) => id === removed.rule.id) ? removed : null;
  const nextIndex = pendingUndo?.nextId ? rules.findIndex(({ id }) => id === pendingUndo.nextId) : -1;
  const previousIndex = pendingUndo?.previousId ? rules.findIndex(({ id }) => id === pendingUndo.previousId) : -1;
  const undoIndex = nextIndex >= 0 ? nextIndex : previousIndex >= 0 ? previousIndex + 1 : Math.min(pendingUndo?.index ?? 0, rules.length);
  const hasRows = rules.length > 0 || inherited.length > 0;

  function move(from: number, to: number) {
    const next = [...rules];
    const [rule] = next.splice(from, 1);
    if (!rule) return;
    next.splice(to, 0, rule);
    change?.(next);
  }

  const undo = pendingUndo ? (
    <DenNotice key="undo" presentation="inline" icon={null} tone="neutral" message="Removed just now" className="min-h-12"
      action={<DenButton variant="ghost" size="sm" onClick={() => {
        change?.([...rules.slice(0, undoIndex), pendingUndo.rule, ...rules.slice(undoIndex)]);
        setRemoved(null);
      }}>Undo</DenButton>} />
  ) : null;

  return (
    <div className="@container flex min-w-0 flex-col gap-2 text-[13px] text-[var(--dls-text-primary)]" data-testid="prototype-route-rules">
      {hasRows ? <p className={quietText}>Later routes win over earlier ones.</p> : null}
      {!hasRows && !pendingUndo ? <p className={`py-2 ${quietText}`}>No routes. {scopeName}&apos;s rules apply to every secret.</p> : null}
      {hasRows || pendingUndo ? (
        <ItemPanel>
          {inherited.map(({ rule, from }) => <RouteRow key={`inherited-${from}-${rule.id}`} rule={rule} from={from} suggestions={suggestions} />)}
          {rules.flatMap((rule, index) => {
            const row = <RouteRow key={rule.id} rule={rule} suggestions={suggestions} actions={change ? {
              changeDial: (dial) => change(rules.map((entry) => entry.id === rule.id ? { ...entry, dial } : entry)),
              moveUp: index > 0 ? () => move(index, index - 1) : undefined,
              moveDown: index < rules.length - 1 ? () => move(index, index + 1) : undefined,
              remove: () => {
                setRemoved({ rule, index, nextId: rules[index + 1]?.id, previousId: rules[index - 1]?.id });
                change(rules.filter((entry) => entry.id !== rule.id));
              },
            } : undefined} />;
            return undo && index === undoIndex ? [undo, row] : [row];
          })}
          {undoIndex === rules.length ? undo : null}
        </ItemPanel>
      ) : null}
      {change ? adding ? (
        <AddRoute suggestions={suggestions} onAdd={(rule) => { change([...rules, rule]); setAdding(false); }} onCancel={() => setAdding(false)} />
      ) : (
        <DenButton variant="secondary" size="sm" icon={Plus} className="self-start" onClick={() => setAdding(true)}>Add a route</DenButton>
      ) : null}
    </div>
  );
}

const trusting = POLICIES.trusting;
const previewInherited = trusting.everyone.map((rule) => ({ rule, from: "Everyone" }));
const previewSuggestions: Suggestions = [
  {
    pattern: `${SECRETS.freestyle.source.command.slice(0, 3).join(" ")} * --env dev *`,
    label: `Dev keys from ${SECRETS.freestyle.source.store}`,
  },
  { pattern: `${SECRETS.stripeLive.source.command.join(" ").split("/Stripe/")[0]}/*`, label: `Finance vault in ${SECRETS.stripeLive.source.store}` },
  ...Array.from(new Set(Object.values(SECRETS).flatMap(({ source }) => source.kind === "command" ? [source.store] : [])))
    .map((store) => ({ pattern: `store:${store}`, label: `Anything from ${store}` })),
];

export function Preview() {
  const [engineering, setEngineering] = useState(() => trusting.teams.find(({ id }) => id === TEAMS.engineering)?.rules ?? []);
  const [support, setSupport] = useState<Rule[]>([]);

  return (
    <div className="flex w-full max-w-5xl flex-col gap-8">
      <Stage label="Engineering">
        <RouteRuleList scopeName="Engineering" rules={engineering} inherited={previewInherited} onChange={setEngineering} suggestions={previewSuggestions} />
      </Stage>
      <Stage label="Support">
        <RouteRuleList scopeName="Everyone" rules={support} onChange={setSupport} suggestions={previewSuggestions} />
      </Stage>
      <Stage label="Everyone, read only">
        <RouteRuleList scopeName="Everyone" rules={trusting.everyone} editable={false} suggestions={previewSuggestions} />
      </Stage>
    </div>
  );
}
