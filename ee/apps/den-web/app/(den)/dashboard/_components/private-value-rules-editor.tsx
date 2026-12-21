import {
  PRIVATE_VALUE_DEFAULT_DIAL, PRIVATE_VALUE_DIAL_LABELS, privateValueRuleMeans, PRIVATE_VALUE_DIALS, PRIVATE_VALUE_RULES_MAX,
  resolvePrivateValueUse, type PrivateValueDial, type PrivateValueRule,
} from "@openwork/types/den/private-value-layers";
import { ArrowDown, ArrowUp, Lock, LockOpen, Pencil, Plus, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { DenButton } from "../../_components/ui/button";
import { DenChip } from "../../_components/ui/chip";
import { COMPACT_INPUT_CLASS, SECTION_TITLE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSelect } from "../../_components/ui/select";
import { DenSwitch } from "../../_components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../_components/ui/tooltip";
import {
  buildPreviewInput, builtInDefault, defaultRule, moveRoute, putRoute, readPattern, removeRule, routeChoices,
  ruleLabel, setDefaultRule, teamRuleState, writePattern, type PreviewPolicy, type PreviewRequest, type PreviewTeam,
} from "./private-value-rules";
import { ScopeChip, SettingRow, UseEveryonesButton } from "./scoped-setting";
import type { TeamScope } from "./team-scope";

const quiet = "text-[12px] leading-4 text-[var(--dls-text-secondary)]";
const divider = "border-[var(--dls-border)]";
const iconButton = "size-8 shrink-0 px-0!";
const lockHelp = "Lock this rule so teams and members below it can't change it.";
const dialOptions = PRIVATE_VALUE_DIALS.map((dial) => ({ kind: dial, label: PRIVATE_VALUE_DIAL_LABELS[dial] }));
type EditorProps = { organization: string; scope: TeamScope; everyone: PreviewPolicy; teams: PreviewTeam[]; editable: boolean; onChange: (rules: PrivateValueRule[]) => void };

function Choice<T extends string>({ options, value, onChange, label, showLabel, disabled, testId }: {
  options: ReadonlyArray<{ kind: T; label: string }>; value: T; onChange: (value: T) => void; label: string; showLabel?: boolean; disabled?: boolean; testId?: string;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      {showLabel && <label htmlFor={id} className={`mb-1 block ${quiet}`}>{label}</label>}
      <DenSelect id={id} size="sm" aria-label={label} value={value} disabled={disabled} menuWidth="trigger" data-testid={testId} onChange={(event) => {
        const choice = options.find((opt) => opt.kind === event.target.value);
        if (choice) onChange(choice.kind);
      }}>
        {options.map((choice) => <option key={choice.kind} value={choice.kind}>{choice.label}</option>)}
      </DenSelect>
    </div>
  );
}

function TextField({ label, value, onChange, placeholder, disabled, maxLength }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; disabled?: boolean; maxLength?: number;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={`mb-1 block ${quiet}`}>{label}</label>
      <DenInput id={id} className={COMPACT_INPUT_CLASS} value={value} autoComplete="off" spellCheck={false} disabled={disabled} maxLength={maxLength} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

function RuleRow({ rule, scope, editable, inherited = false, lockedByEveryone = false, ignoredDial, onChange, onInherit, actions }: {
  rule: PrivateValueRule; scope: TeamScope; editable: boolean; inherited?: boolean; lockedByEveryone?: boolean; ignoredDial?: PrivateValueDial;
  onChange?: (rule: PrivateValueRule) => void; onInherit?: () => void; actions?: { edit: () => void; remove: () => void; up?: () => void; down?: () => void };
}) {
  const labelId = useId();
  const label = ruleLabel(rule);
  const disabled = !editable || lockedByEveryone || !onChange;
  const locked = lockedByEveryone || !!rule.locked;
  return (
    <div data-testid="private-value-rule" data-rule-id={rule.id} className="[overflow-wrap:anywhere]">
      <SettingRow flush labelId={labelId} label={label} aside={scope.kind === "team" && (
        <span data-testid={inherited || lockedByEveryone ? "private-value-rule-inherited" : undefined}>
          <ScopeChip scope={scope} changed={!inherited && !ignoredDial} />
        </span>
      )} stateLine={(
        <>
          {rule.dial === "blocked" && <Lock className="mr-1 inline size-3" aria-hidden="true" />}
          {inherited && onChange && !lockedByEveryone && <span>Uses Everyone&apos;s: {PRIVATE_VALUE_DIAL_LABELS[rule.dial]}. </span>}
          {privateValueRuleMeans(rule)}
          {ignoredDial && <span className="ml-1 font-medium">Not in force: Everyone&apos;s rule is locked. This team set “{PRIVATE_VALUE_DIAL_LABELS[ignoredDial]}”.</span>}
        </>
      )}>
        {onInherit && <UseEveryonesButton settingLabel={label} disabled={!editable} onClick={onInherit} />}
        <div className="w-44 max-w-full">
          <Choice options={dialOptions} value={rule.dial} label={`When members are asked: ${label}`} testId="private-value-rule-dial" disabled={disabled} onChange={(dial) => onChange?.({ ...rule, dial })} />
        </div>
        {lockedByEveryone ? (
          <span className={`inline-flex items-center gap-1 ${quiet}`} data-testid="private-value-rule-lock"><Lock aria-hidden="true" className="size-3.5" />Locked by Everyone</span>
        ) : (
          <Tooltip>
            <TooltipTrigger render={<DenButton size="sm" variant="ghost" icon={locked ? Lock : LockOpen} disabled={disabled} aria-label={`Lock ${label}`} aria-pressed={locked} data-testid="private-value-rule-lock" onClick={() => onChange?.({ ...rule, locked: !locked })} />}>
              {locked ? "Locked" : "Lock"}
            </TooltipTrigger>
            <TooltipContent>{lockHelp}</TooltipContent>
          </Tooltip>
        )}
      </SettingRow>
      {(rule.note || actions) && (
        <div className="-mt-1 flex flex-wrap items-center justify-between gap-2 pb-2">
          <span className={quiet}>{rule.note}</span>
          {actions && <span className="flex items-center gap-1">
            <DenButton size="sm" variant="ghost" aria-label={`Edit ${label}`} icon={Pencil} disabled={!editable || lockedByEveryone} onClick={actions.edit}>Edit</DenButton>
            <DenButton size="sm" variant="ghost" className={iconButton} aria-label={`Move ${label} up`} title="Move up" icon={ArrowUp} disabled={!editable || !actions.up} onClick={actions.up} />
            <DenButton size="sm" variant="ghost" className={iconButton} aria-label={`Move ${label} down`} title="Move down" icon={ArrowDown} disabled={!editable || !actions.down} onClick={actions.down} />
            <DenButton size="sm" variant="ghost" className={iconButton} aria-label={`Remove ${label}`} title="Remove rule" icon={X} data-testid="private-value-rule-remove" disabled={!editable} onClick={actions.remove} />
          </span>}
        </div>
      )}
    </div>
  );
}

function RouteForm({ rule, rules, onDone, cancel }: { rule?: PrivateValueRule; rules: PrivateValueRule[]; onDone: (rules: PrivateValueRule[]) => void; cancel: () => void }) {
  const [secret, setSecret] = useState(() => readPattern("secret", rule?.secret ?? "*"));
  const [place, setPlace] = useState(() => readPattern("place", rule?.place ?? "programs"));
  const [dial, setDial] = useState<PrivateValueDial>(rule?.dial ?? PRIVATE_VALUE_DEFAULT_DIAL);
  const [note, setNote] = useState(rule?.note ?? "");
  const [error, setError] = useState("");
  const secretText = secret.kind === "source:" || secret.kind === "named";
  const secretPattern = writePattern(secret.kind, secret.text);
  const placePattern = writePattern(place.kind, place.text);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (secret.kind === "named" && readPattern("secret", secretPattern).kind !== "named") {
      setError("Choose the matching value source, or enter a different name.");
      return;
    }
    const result = putRoute(rules, {
      id: rule?.id ?? crypto.randomUUID().slice(0, 8), secret: secretPattern, place: placePattern, dial,
      ...(rule?.locked ? { locked: true } : {}), ...(note.trim() ? { note: note.trim() } : {}),
    }, !!rule);
    if ("error" in result) setError(result.error);
    else onDone(result.rules);
  }
  return (
    <form className={`grid gap-3 border-t py-3 ${divider}`} data-testid="private-value-rule-form" aria-label={rule ? "Edit rule" : "Add a rule"} onSubmit={submit} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); cancel(); }
    }}>
      <div className="grid min-w-0 gap-3 @md:grid-cols-2">
        <div className="space-y-2">
          <Choice label="Which values" showLabel value={secret.kind} options={routeChoices.secret} onChange={(kind) => { setError(""); setSecret({ kind, text: "" }); }} />
          {secretText && <TextField label={secret.kind === "named" ? "Value name or pattern" : "Source program name"} value={secret.text} placeholder={secret.kind === "named" ? "DEPLOY_TOKEN" : "op"} onChange={(text) => { setError(""); setSecret({ ...secret, text }); }} />}
        </div>
        <div className="space-y-2">
          <Choice label="Where" showLabel value={place.kind} options={routeChoices.place} onChange={(kind) => { setError(""); setPlace({ kind, text: "" }); }} />
          {place.kind.endsWith(":") && <TextField label={place.kind === "program:" ? "Program or command pattern" : "Website host or pattern"} placeholder={place.kind === "program:" ? "deploy *" : "*.example.com"} value={place.text} onChange={(text) => { setError(""); setPlace({ ...place, text }); }} />}
        </div>
        <div>
          <Choice label="When members are asked" showLabel options={dialOptions} value={dial} onChange={setDial} testId="private-value-rule-dial" />
          <p className={`mt-1 ${quiet}`}>{privateValueRuleMeans({ dial, place: placePattern })}</p>
        </div>
        <TextField label="Note (optional)" maxLength={200} value={note} onChange={setNote} />
      </div>
      {error && <DenNotice presentation="inline" tone="error" message={error} />}
      <div className="flex justify-end gap-2">
        <DenButton variant="ghost" size="sm" onClick={cancel}>Cancel</DenButton>
        <DenButton type="submit" variant="secondary" size="sm">{rule ? "Apply changes" : "Add rule"}</DenButton>
      </div>
    </form>
  );
}

const sources = [{ kind: "command", label: "From a program" }, { kind: "pasted", label: "Already pasted in this chat" }] as const;
const destinations = [{ kind: "program", label: "A program" }, { kind: "request", label: "A website request" }, { kind: "page", label: "A website page" }] as const;
const resultLabels = { blocked: "Blocked", ask: "Asks the member", auto: "Runs without asking" };

function TryPrivateValue({ organization, scope, everyone, teams, editable }: Omit<EditorProps, "onChange">) {
  const [teamId, setTeamId] = useState("");
  const [request, setRequest] = useState<PreviewRequest>({ name: "DEPLOY_TOKEN", source: "command", program: "op", destination: "program", command: "deploy", url: "https://api.example.com", handsOff: false });
  const patch = (value: Partial<PreviewRequest>) => setRequest((old) => ({ ...old, ...value }));
  const selectedTeams = teams.filter((t) => t.scopeId === (scope.kind === "team" ? scope.teamId : teamId));
  const preview = buildPreviewInput(organization, everyone, selectedTeams, request);
  const outcome = "input" in preview ? resolvePrivateValueUse(preview.input) : null;
  const longest = outcome?.offers.filter((offer) => offer.available).at(-1);
  return (
    <section className={`mt-2 space-y-3 border-y py-4 ${divider}`} data-testid="private-value-try" aria-label="Try a private value request">
      <h5 className={SECTION_TITLE_CLASS}>Try a private value</h5>
      <div className="grid items-start gap-4 @3xl:grid-cols-2">
        <div className="grid gap-2.5 @md:grid-cols-2">
          <TextField label="Value name" value={request.name} disabled={!editable} onChange={(name) => patch({ name })} />
          <Choice label="Where it comes from" showLabel options={sources} value={request.source} disabled={!editable} onChange={(source) => patch({ source })} />
          {request.source === "command" && <TextField label="Source program" value={request.program} disabled={!editable} onChange={(program) => patch({ program })} />}
          {scope.kind === "everyone" ? <Choice label="Team" showLabel options={[{ kind: "", label: "Everyone only" }, ...teams.map((t) => ({ kind: t.scopeId, label: t.name }))]} value={teamId} disabled={!editable} onChange={setTeamId} />
            : <p className={`self-end pb-2 ${quiet}`}>Team: {scope.teamName}</p>}
          <Choice label="Where it goes" showLabel options={destinations} value={request.destination} disabled={!editable} onChange={(destination) => patch({ destination })} />
          {request.destination === "program" ? <TextField label="Command to try" value={request.command} disabled={!editable} onChange={(command) => patch({ command })} />
            : <TextField label="Website URL" value={request.url} disabled={!editable} onChange={(url) => patch({ url })} />}
          <label className={`col-span-full mt-1 flex items-center gap-2 ${quiet}`}>
            <DenSwitch size="sm" aria-label="With hands-off mode on in the chat" checked={request.handsOff} disabled={!editable} onChange={(handsOff) => patch({ handsOff })} />With hands-off mode on in the chat
          </label>
        </div>
        {outcome ? <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
          <div aria-live="polite" aria-atomic="true" className="space-y-1">
            <p className={SECTION_TITLE_CLASS} data-testid="private-value-try-outcome" data-result={outcome.result}>
              {outcome.result === "blocked" && <Lock className="mr-1 inline size-3.5" aria-hidden="true" />}
              <strong className="font-semibold">{resultLabels[outcome.result]}</strong><span className="font-normal">{outcome.summary.startsWith(`${resultLabels[outcome.result]} `) ? outcome.summary.slice(resultLabels[outcome.result].length) : ` — ${outcome.summary}`}</span>
            </p>
            <p className={quiet}>Longest approval: {longest?.label ?? "None"}</p>
          </div>
          <ol className={`space-y-2 border-l pl-3 ${divider}`} aria-label="Permission layers" data-testid="private-value-try-trace">
            {outcome.trace.map((step) => <li key={step.layer.layer} className={quiet} data-decisive={step.decisive}>
              <span className="inline-flex items-center gap-1 font-medium text-[var(--dls-text-primary)]">
                {step.locked && <Lock className="size-3" aria-label="Locked" />}{step.layer.name}
                {step.decisive && <DenChip>Decides</DenChip>}
              </span>
              <span className="block">{step.text}</span>
            </li>)}
          </ol>
        </div> : "error" in preview && <DenNotice presentation="inline" tone="neutral" message={preview.error} />}
      </div>
    </section>
  );
}

export function PrivateValueRulesEditor(props: EditorProps) {
  const { scope, everyone, teams, editable, onChange } = props;
  const isTeam = scope.kind === "team";
  const own = isTeam ? teams.find((t) => t.scopeId === scope.teamId)?.privateValueRules ?? [] : everyone.privateValueRules;
  const storedDefault = defaultRule(own);
  const everyoneDefault = defaultRule(everyone.privateValueRules);
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const capacity = own.length < PRIVATE_VALUE_RULES_MAX;
  const routes = own.filter((rule) => rule !== storedDefault);
  const inheritedRoutes = isTeam ? everyone.privateValueRules.filter((rule) => rule !== everyoneDefault) : [];
  const inheritedDefault = isTeam && !storedDefault;
  const fallback = isTeam ? everyoneDefault ?? builtInDefault : builtInDefault;
  const defaultState = teamRuleState(everyone.privateValueRules, storedDefault, builtInDefault);
  const shownDefault = storedDefault ?? fallback;
  function commit(rules: PrivateValueRule[]) { onChange(rules); setEditing(null); }
  return (
    <section className="@container min-w-0" aria-label="When members are asked" data-testid="private-value-rules">
      <h4 className={`mt-2 ${SECTION_TITLE_CLASS}`}>When members are asked</h4>
      {(routes.length > 0 || inheritedRoutes.length > 0) && <p className={`mt-1 ${quiet}`}>Rules lower in the list win.</p>}
      <RuleRow rule={{ ...shownDefault, id: "default", dial: isTeam ? defaultState.dial : shownDefault.dial }} scope={scope}
        inherited={inheritedDefault} lockedByEveryone={isTeam && !!everyoneDefault?.locked} ignoredDial={isTeam && defaultState.notInForce ? storedDefault?.dial : undefined}
        editable={editable && (capacity || !!storedDefault)} onChange={(rule) => onChange(setDefaultRule(own, rule, isTeam))}
        onInherit={isTeam && storedDefault ? () => onChange(setDefaultRule(own, null, true)) : undefined} />
      {inheritedRoutes.length > 0 && <div className={`divide-y divide-[var(--dls-border)] border-t ${divider}`}>
        <p className={`pt-2 ${quiet}`}>Everyone&apos;s routes</p>
        {inheritedRoutes.map((rule) => <RuleRow key={rule.id} rule={rule} scope={scope} editable={false} inherited lockedByEveryone={!!rule.locked} />)}
      </div>}
      {routes.map((rule, index) => {
        const state = isTeam ? teamRuleState(everyone.privateValueRules, rule, rule) : null;
        return <div key={rule.id} className={`border-t ${divider}`}>
          {editing?.id === rule.id && editable ? <RouteForm rule={rule} rules={own} onDone={commit} cancel={() => setEditing(null)} /> :
            <RuleRow rule={state?.notInForce ? { ...rule, dial: state.dial } : rule} scope={scope} editable={editable} lockedByEveryone={!!state?.inherited?.locked}
              ignoredDial={state?.notInForce ? rule.dial : undefined} onChange={(next) => onChange(own.map((r) => r.id === rule.id ? next : r))}
              actions={{ edit: () => setEditing({ id: rule.id }), remove: () => commit(removeRule(own, rule.id)),
                up: index > 0 ? () => onChange(moveRoute(own, rule.id, -1)) : undefined, down: index + 1 < routes.length ? () => onChange(moveRoute(own, rule.id, 1)) : undefined }} />}
        </div>;
      })}
      {editing?.id === null && editable ? <RouteForm rules={own} onDone={commit} cancel={() => setEditing(null)} /> :
        <DenButton variant="ghost" size="inline" icon={Plus} disabled={!editable || !capacity} data-testid="private-value-rule-add" onClick={() => setEditing({ id: null })}>Add a rule</DenButton>}
      {!capacity && <p className={quiet}>At most {PRIVATE_VALUE_RULES_MAX} rules. Remove a rule to add another.</p>}
      <TryPrivateValue {...props} />
    </section>
  );
}
