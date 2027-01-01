import { useState } from "react";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import type { AccessReport, SharingProps, TeamOption, Teammate } from "@openwork/types/extension-workspace";
import { Button } from "@/components/ui/button";

type Directory = { people: readonly Teammate[]; teams: readonly TeamOption[] | null };
type Inspection = { revision: number; value: AccessReport };
const control = "min-w-0 max-w-full truncate rounded-lg border bg-background px-3 py-2 text-sm";
const row = "flex flex-wrap items-center gap-2";
const hint = "text-xs leading-relaxed text-muted-foreground";

function explanation(report: AccessReport) {
  const names = report.teams.join(", ");
  switch (report.source) {
    case "blocked": return "Removed directly. Team access is blocked.";
    case "none": return "No direct or team access.";
    case "unassigned": return "This person needs the extension assigned first.";
    case "unavailable": return "This person does not have the required organization access.";
    case "teams": return "Inherited from " + (names || "a team") + ". More specific rules take priority. Matching team rules keep only shared actions.";
    case "direct": return "Direct access · " + report.role + (names ? ". This overrides " + names + "." : ".");
  }
}

function Report({ report, single }: { report: AccessReport; single: boolean }) {
  const allowed = [report.read ? "view" : "", report.update ? "edit" : "", report.remove ? "delete" : ""].filter(Boolean);
  const rights = new Intl.ListFormat("en").format(allowed);
  const scope = report.total === 1 ? "1 saved item" : report.total + " saved items";
  const context = report.assistant === 1 ? "1 item" : report.assistant + " items";
  return <PublicPart path="app.workspace.sharing.report" value={{}}>
    <div role="status" className="grid gap-1 rounded-xl bg-muted p-3 text-sm">
      <p className="font-medium">{explanation(report)}</p>
      {single || report.total === 1
        ? <p>{rights ? "Can " + rights + " this item." : "Cannot view this item."}</p>
        : <p>{scope} · Can view {report.read}, edit {report.update} and delete {report.remove}.</p>}
      <p className={hint}>{!report.ask ? "Cannot ask the shared assistant." : single
        ? report.assistant ? "Can ask the assistant about this item." : "The assistant cannot read this item for them."
        : (report.assistant ? "Can ask the assistant about " + context + ". " : "Can ask questions without including any saved items. ") +
          (report.assistantPeople ? "Whole-workspace questions can include the member list." : "The member list stays private.")}</p>
    </div>
  </PublicPart>;
}

export function WorkspaceSharing(props: SharingProps) {
  const { space, selected } = props;
  if (!space.canShare || !space.current) return null;
  return <PublicPart path="app.workspace.sharing.panel" value={{ label: "Access to this " + props.noun }}>
    {({ label }) => <div role="group" aria-label={label}>
      <SharingPanel key={JSON.stringify([space.memberId, space.current?.id, selected])} {...props} />
    </div>}
  </PublicPart>;
}

function SharingPanel({ space, noun, items, selected }: SharingProps) {
  const [directory, show] = useState<Directory>();
  const [target, choose] = useState("");
  const [record, select] = useState(selected ?? "");
  const [level, change] = useState<"" | "viewer" | "participant" | "editor">("");
  const [policy, limit] = useState("");
  const [checked, inspect] = useState<Inspection>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [notice, notify] = useState("");
  useLayoutProtection(busy);
  if (!space.canShare || !space.current) return null;
  const { revision } = space.current;
  const me = space.members.find(member => member.memberId === space.memberId);
  const person = directory?.people.find(entry => entry.memberId === target);
  const team = directory?.teams?.find(entry => entry.teamId === target);
  const active = team ? space.teams.some(entry => entry.teamId === target) : space.members.some(entry => entry.memberId === target);
  const item = items.find(entry => entry.id === record);
  const path = item && space.recordPath(item.id);
  const missing = !!record && !path;
  const canApply = !!level && (team || person?.assigned) && !missing && !busy;
  function reset() {
    inspect(undefined);
    report("");
    notify("");
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    wait(true);
    reset();
    try { await action(); }
    catch (cause) { report(cause instanceof Error ? cause.message : "Check access and try again."); }
    finally { wait(false); }
  }
  async function open() {
    const [people, teams] = await Promise.all([space.people(), space.teamOptions()]);
    show({ people, teams });
    change("");
    choose(people.find(entry => space.members.some(member => member.memberId === entry.memberId))?.memberId ?? space.memberId);
  }
  async function apply() {
    const recipient = person?.name ?? team?.name;
    if (!recipient || !level || !canApply) return;
    const scope = path ? "the " + noun + " title, this item and any items nested under it" : "the whole " + noun + ", including future items";
    if (!window.confirm("Give " + recipient + " " + level + " access to " + scope + "? This replaces their current " +
      (team ? "team rules." : "direct access and overrides team rules."))) return;
    const access = { resources: [{ path: path ?? [], access: path && level === "editor" ? ["read", "update"] as const : level }] };
    if (team) await space.shareTeam(team.teamId, access);
    else if (person) await space.share(person.email, path ? access : level);
    change("");
    notify("Access saved. Check again to see the current permissions.");
  }
  async function remove() {
    if (!window.confirm(team ? "Remove this team’s rules? Other grants still apply." :
      "Remove this person’s access, including any current team access?")) return;
    if (team) await space.revokeTeam(team.teamId);
    else if (person) await space.revoke(person.memberId);
    notify("Access removed.");
  }
  async function savePolicy() {
    if (!policy || (policy === "item" && !path)) return;
    if (!window.confirm("Replace the shared assistant’s access for everyone in this " + noun + "? Existing replies stay saved.")) return;
    if (policy === "item" && path) await space.setAgentAccess({ resources: [{ path, access: "viewer" }] });
    else if (policy === "none") await space.setAgentAccess({ resources: [{ path: ["data"], access: "none" }] });
    else await space.setAgentAccess(null);
    limit("");
    notify("Assistant access saved.");
  }
  return <div className="grid min-w-0 gap-3">
    <div className={row}>
      <PublicPart path="app.workspace.sharing.open" value={{ label: directory ? "Refresh people" : "Manage access", disabled: busy }}>
        {({ label }) => <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(open)}>{label}</Button>}
      </PublicPart>
      <p className={hint}>{space.members.map(member => member.name).join(", ")}</p>
    </div>
    {directory && <>
      <div className={row}>
        <PublicPart path="app.workspace.sharing.person" value={{ label: "Person or team" }}>
          {({ label }) => <select aria-label={label} className={control} disabled={busy} value={target}
            onChange={event => { choose(event.target.value); change(""); reset(); }}>
            <option value={space.memberId}>{me?.name ?? "Owner"} (you)</option>
            <optgroup label="Teammates">
              {directory.people.map(entry => <option key={entry.memberId} value={entry.memberId}>
                {entry.name} · {entry.email}{entry.assigned ? "" : " · unassigned"}
              </option>)}
            </optgroup>
            {!!directory.teams?.length && <optgroup label="Teams">
              {directory.teams.map(entry => <option key={entry.teamId} value={entry.teamId}>{entry.name}</option>)}
            </optgroup>}
          </select>}
        </PublicPart>
        <PublicPart path="app.workspace.sharing.item" value={{ label: "Shared item" }}>
          {({ label }) => <select aria-label={label} className={control} disabled={busy} value={record}
            onChange={event => { select(event.target.value); change(""); limit(""); reset(); }}>
            <option value="">Whole {noun}</option>
            {missing && <option value={record}>Unavailable item</option>}
            {items.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>}
        </PublicPart>
        {!team && <PublicPart path="app.workspace.sharing.check" value={{ label: "Check access", disabled: busy || missing }}>
          {({ label }) => <Button size="sm" variant="outline" disabled={busy || missing} onClick={() => void run(async () =>
            inspect({ revision, value: await space.explain(target, record || undefined) }))}>{label}</Button>}
        </PublicPart>}
      </div>
      {missing && <p role="alert">This item is unavailable. Choose another item.</p>}
      {checked && (checked.revision === revision && !missing
        ? <Report report={checked.value} single={!!record} />
        : <p role="status">The {noun} changed. Check access again.</p>)}
      {team && <p className={hint}>A direct grant or removal overrides team rules. Choose a person to check effective access.</p>}
      {directory.teams === null && <p className={hint}>Team names require permission to view teams.</p>}
      {(person?.assigned || team) && <div className={row}>
        <PublicPart path="app.workspace.sharing.role" value={{ label: "New access" }}>
          {({ label }) => <select aria-label={label} className={control} value={level} disabled={busy}
            onChange={event => { const value = event.target.value; change(value === "participant" || value === "editor" || value === "viewer" ? value : ""); }}>
            <option value="">Choose new access</option>
            <option value="viewer">Viewer · read only</option>
            {!record && space.canAsk && <option value="participant">Participant · read and ask</option>}
            {space.canEdit && <option value="editor">{record ? "Editor · view and edit this item" : "Editor · read and change items"}</option>}
          </select>}
        </PublicPart>
        <PublicPart path="app.workspace.sharing.apply" value={{ disabled: !canApply }}>
          <Button size="sm" variant="secondary" disabled={!canApply} onClick={() => void run(apply)}>{record ? "Share only this item" : "Share whole " + noun}</Button>
        </PublicPart>
        {active && <PublicPart path="app.workspace.sharing.remove" value={{ disabled: busy }}>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(remove)}>Remove access</Button>
        </PublicPart>}
      </div>}
      {space.canAsk && <div className="grid gap-2 border-t pt-3">
        <p className="font-medium">Shared assistant</p>
        <p className={hint}>{space.agentAccess.length ? "Custom limits apply." : "Follows each person’s access."} These limits apply to new questions for everyone. They do not grant anyone access.</p>
        <div className={row}>
          <PublicPart path="app.workspace.sharing.assistant" value={{ label: "Assistant access" }}>
            {({ label }) => <select aria-label={label} className={control} value={policy} disabled={busy} onChange={event => limit(event.target.value)}>
              <option value="">Choose a limit</option>
              <option value="inherit">Follow each person’s access</option>
              <option value="none">No records or member list</option>
              {path && <option value="item">Only the selected item</option>}
            </select>}
          </PublicPart>
          <PublicPart path="app.workspace.sharing.limit" value={{ disabled: busy || !policy || missing }}>
            <Button size="sm" variant="outline" disabled={busy || !policy || missing} onClick={() => void run(savePolicy)}>Save limit</Button>
          </PublicPart>
        </div>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
