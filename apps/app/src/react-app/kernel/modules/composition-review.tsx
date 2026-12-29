import { compose, defaultsFor, diff, propose, type ClientApp, type Composition, type Decisions, type Edit, type ItemDecision, type PublicNode } from "@openwork/ui/modules";
import { ArrowRight, ChevronRight, PanelTop, SquarePen } from "lucide-react";
import { useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { glyph } from "./composition";
import type { ComposerPolicy } from "./composer-policy";

export type Draft = { revision: string; edits: Decisions; reset?: boolean; provider: string | null; policies?: ComposerPolicy[] };
type Installed = { name: string; source: string; action?: string };
type Change = { target: string; label: string; before: string; after: string; reset?: boolean };

const properties: Record<string, string> = {
  "composer.button.voice.icon": "Microphone icon",
  "composer.button.voice.action": "Start recording",
  "composer.button.voice.render": "Microphone button",
  "composer.button.voice.label": "Microphone label",
  "sidebar.newSession.label": "New task label",
  "sidebar.newSession.icon": "New task icon",
};

function words(value: string) {
  return value.replace(/[-_]+/g, " ").replace(/([a-z\d])([A-Z])/g, (_, a: string, b: string) => a + " " + b.toLowerCase())
    .replace(/^./, c => c.toUpperCase());
}

function text(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function ownerNames(current: Composition, next: Composition) {
  const names = new Map(next.report.sources.map(source => [source.id, source.name]));
  const titles = new Map([["openwork", "OpenWork"]]);
  for (const feature of [...current.report.features, ...next.report.features]) {
    const [source, key] = feature.id.split("/");
    const name = names.get(source) ?? source;
    const detail = text(feature.title, words(key));
    titles.set(feature.id, detail === name ? name : name + " / " + detail);
  }
  const used = new Set<string>(), duplicate = new Set<string>();
  for (const title of titles.values()) {
    if (used.has(title)) duplicate.add(title);
    used.add(title);
  }
  return (id: string) => {
    const name = titles.get(id) ?? id;
    return id !== "openwork" && duplicate.has(name) ? name + " (" + id + ")" : name;
  };
}

function pathName(path: string) {
  return path.split(".").map(words).join(" / ");
}

function property(target: string) {
  if (properties[target]) return properties[target];
  const index = target.lastIndexOf(".");
  const field = target.slice(index + 1);
  return pathName(target.slice(0, index)) + " " + (field === "render" ? "view" : field);
}

function placement(item: ItemDecision, node?: PublicNode) {
  if (item.target === "sidebar.top") return "Sidebar";
  if (item.target === "content") return "Page";
  const position = node?.props.position;
  const prefix = position === "wrap" ? "Around " : position === "before" ? "Before " : position === "after" ? "After " : "";
  return prefix + pathName(item.target);
}

function itemName(item: ItemDecision) {
  return item.target === "content" || item.target === "sidebar.top" ? text(item.label, "Untitled") : words(item.label);
}

function indexTree(root: PublicNode) {
  const nodes = new Map<string, PublicNode>();
  function visit(node: PublicNode) {
    nodes.set(node.id, node);
    node.children.forEach(visit);
  }
  visit(root);
  return nodes;
}

function describe(value: string | undefined, field: string, owner: string) {
  if (value === undefined || (owner === "openwork" && value === "native")) return "OpenWork default";
  if (typeof value !== "string") return "Custom value";
  if (field === "action") return owner === "openwork" ? "Built-in action" : "Custom action";
  if (field === "render") return owner === "openwork" ? "Built-in view" : "Custom view";
  if (field === "icon") return value === "source" ? "Custom icon" : words(value);
  if (field === "visible") return value === "true" ? "Shown" : "Hidden";
  if (field === "compact") return value === "true" ? "Compact" : "Standard";
  return value;
}

function reviewChanges(current: Composition, next: Composition, nodes: Map<string, PublicNode>, title: (owner: string) => string) {
  const prior = indexTree(current.report.tree);
  const previous = new Map(current.report.items.map(item => [item.id, item]));
  const items = new Map([...current.report.items, ...next.report.items].map(item => [item.id, item]));
  const changes: Change[] = [];
  for (const { target } of diff(current.report.tree, next.report.tree)) {
    const item = items.get(target);
    if (item) {
      const a = prior.get(target), b = nodes.get(target);
      if (!a?.visible && !b?.visible) continue;
      const state = (node?: PublicNode) => {
        if (!node) return "Absent";
        if (!node.visible) return "Hidden";
        return a && b && a.order !== b.order ? "Order " + node.order : "Shown";
      };
      changes.push({
        target, label: itemName(item) + " (" + placement(item, b ?? a) + ") · " + title(item.owner),
        before: state(a), after: state(b), reset: (b ?? a)?.props.position === "wrap" || (item.target === "content" && a?.visible),
      });
      continue;
    }
    if (prior.has(target) || nodes.has(target)) continue;
    const index = target.lastIndexOf(".");
    const path = target.slice(0, index), field = target.slice(index + 1);
    const a = prior.get(path), b = nodes.get(path);
    if (items.has(path) && (!a || !b)) continue;
    const value = (node?: PublicNode, other?: PublicNode) => {
      const owner = node?.owners[field] ?? "openwork";
      const text = describe(node?.props[field] ?? other?.displaced[field], field, owner);
      return owner === "openwork" && text === "OpenWork default" ? text : text + " (" + title(owner) + ")";
    };
    if ((!a && b?.owners[field] === "openwork") || (!b && a?.owners[field] === "openwork")) continue;
    changes.push({ target, label: property(target), before: value(a, b), after: value(b, a), reset: field === "render" || field === "visible" });
  }
  const changed = new Set(changes.map(row => row.target));
  for (const item of next.report.items) {
    const old = previous.get(item.id);
    if (!old || old.enabled === item.enabled || changed.has(item.id)) continue;
    changes.push({
      target: item.id, label: itemName(item) + " (" + placement(item, nodes.get(item.id)) + ") · " + title(item.owner),
      before: old.enabled ? "Enabled" : "Off", after: item.enabled ? "Enabled" : "Off",
    });
  }
  return changes;
}

function Preview({ next }: { next: Composition }) {
  const change = next.microphone;
  const Icon = glyph(typeof change.icon === "string" ? change.icon : undefined);
  const New = glyph(typeof next.newSession.icon === "string" ? next.newSession.icon : undefined, SquarePen);
  return <section aria-label="Composition preview" className="rounded-xl bg-sidebar px-3 py-2 text-sidebar-foreground">
    <h3 className="mb-1 text-xs font-medium text-muted-foreground">Sidebar preview</h3>
    <div className="flex min-w-0 items-center gap-2 py-1">
      <New size={16} className="shrink-0" /><span className="truncate">{text(next.newSession.label, next.report.state.newSessionLabel ?? "New task")}</span>
    </div>
    {next.sidebar.filter(row => row.node.visible).map(({ item, node }) => {
      const Mark = glyph(typeof item.icon === "string" ? item.icon : undefined, PanelTop);
      return <div key={node.id} className="flex min-w-0 items-center gap-2 py-1">
        <Mark size={16} className="shrink-0" /><span className="truncate">{text(item.label, "Untitled")}</span>
      </div>;
    })}
    <div className="mt-2 flex min-w-0 items-center gap-2 border-t py-2">
      <Icon size={16} className="shrink-0" />
      <span className="truncate">{change.render ? "Custom microphone" : text(change.label, "Dictate message")}</span>
    </div>
  </section>;
}

export function CompositionReview({ current: active, app, draft, installed, provider, onChange, onCancel, onApply, project }: {
  project?: (view: Composition) => Composition;
  current: Composition; app: ClientApp; draft: Draft; installed: Installed | null; provider: string | null;
  onChange(value: Draft): void; onCancel(): void; onApply(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const current = project ? project(active) : active;
  const preview = useMemo(() => compose(app, current.report.state, draft.edits), [app, current.report.state, draft.edits]);
  const next = project ? project(preview) : preview;
  const { features, choices, sources, items, state } = next.report;
  const nodes = indexTree(next.report.tree);
  const title = ownerNames(current, next);
  const additions = Map.groupBy(items, item => item.owner);
  const groups = Map.groupBy(features, feature => feature.id.split("/")[0]);
  const changes = reviewChanges(current, next, nodes, title);
  const serviceChanged = provider !== draft.provider;
  const serviceName = (id: string | null) => !id ? "Device dictation" : installed?.source === id ? installed.name : "Unavailable service";
  const unavailable = !!draft.provider && installed?.source !== draft.provider;
  const visible = choices.filter(choice => choice.candidates.some(item => item.visible) || draft.edits.choose[choice.target]);
  const update = (edit: Edit) => onChange({ ...draft, edits: propose(next.report, draft.edits, edit) });

  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
    <DialogContent initialFocus={heading} className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 lg:max-w-3xl">
      <DialogHeader className="min-w-0 pe-8">
        <DialogTitle ref={heading} tabIndex={-1} className="truncate">Customize {app.name}</DialogTitle>
        <DialogDescription className="text-xs wrap-anywhere">Version {app.version} · This workspace on this device. Your account permissions stay the same.</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 items-start gap-5 overflow-y-auto px-1 pb-2 text-sm wrap-anywhere md:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {sources.map(source => <section key={source.id} className="border-b pb-2">
            <div className="flex items-baseline gap-2">
              <h3 className="font-medium">{source.name}</h3>
              <span className="text-xs text-muted-foreground">{source.version}</span>
            </div>
            {groups.get(source.id)?.map(feature => {
              const label = feature.id === source.id + "/main" ? "Enable " + source.name : text(feature.title, words(feature.id.split("/")[1]));
              return <div key={feature.id}>
                <label className="flex min-h-10 cursor-pointer items-center gap-2">
                  <Checkbox checked={feature.enabled} disabled={!!feature.error && !feature.enabled} onCheckedChange={enabled => update({ feature: feature.id, enabled })} />
                  {label}
                </label>
                {feature.error && <p role="alert" className="text-xs text-muted-foreground">{feature.error}</p>}
                {additions.get(feature.id)?.map(item => {
                  const node = nodes.get(item.id);
                  const where = placement(item, node);
                  return <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-2 ps-6 text-xs">
                    <Checkbox checked={item.enabled} disabled={!feature.enabled} aria-label={itemName(item) + " (" + where + ") from " + title(item.owner)}
                      onCheckedChange={enabled => update({ item: item.id, enabled })} />
                    <span className="min-w-0 py-1">
                      <span className="block">{itemName(item)}</span>
                      <span className="text-muted-foreground">{where}{!feature.enabled ? " · Feature off" : item.enabled && !node?.visible ? " · Inactive here" : ""}</span>
                      <span className="sr-only"> from {title(item.owner)}</span>
                    </span>
                  </label>;
                })}
              </div>;
            })}
          </section>)}
          {(installed || draft.provider) && <section>
            <h3 className="font-medium">Transcription service</h3>
            <label className="flex min-h-10 cursor-pointer items-center gap-2">
              <Checkbox checked={!!draft.provider}
                onCheckedChange={checked => onChange({ ...draft, provider: checked ? installed?.source ?? null : null })} />
              {unavailable ? "Service unavailable. Turn off to use device dictation." : installed?.name}
            </label>
            <p className="text-xs leading-relaxed text-muted-foreground">This sends up to 30 seconds of audio per clip and counts toward your member limit. It applies to the composer across apps in this workspace.</p>
          </section>}
          <details className="group text-xs text-muted-foreground">
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1 font-medium text-foreground">
              <ChevronRight size={16} className="shrink-0 transition-transform duration-150 ease-out group-open:rotate-90 motion-reduce:transition-none" />
              Source files and requested access
            </summary>
            <p>Reviewed code runs with the app’s access. Turning off a feature changes its UI and leaves service permissions in place.</p>
            {sources.map(source => <section className="mt-3 grid gap-1" key={source.id}>
              <h4 className="font-medium text-foreground">{source.name} · {source.version}</h4>
              <div>Source <code>{source.id}</code></div>
              <div>Features <code>{groups.get(source.id)?.map(feature => feature.id).join(", ")}</code></div>
              <div>Entry <code>{source.entry}</code></div>
              <div>Build <code>{source.digest}</code></div>
              <div>Files <code>{source.files.join(", ") || source.entry}</code></div>
              {!source.permissions.length && <span>No service permissions</span>}
              {source.permissions.map(permission => <div key={permission}>
                Requested <code>{permission}</code> · {!state.services ? "Availability unknown" : state.services[source.id]?.includes(permission) ? "Available" : "Unavailable"}
              </div>)}
            </section>)}
            {installed && <p className="mt-3">Transcription binding <code>{installed.source}{installed.action && " / " + installed.action}</code></p>}
            {serviceChanged && <p>Selected service <code>{provider ?? "Device dictation"}</code> to <code>{draft.provider ?? "Device dictation"}</code></p>}
          </details>
        </div>
        <div className="min-w-0 space-y-4 max-md:order-first">
          <section aria-live="polite" className="space-y-2">
            <h3 className="font-medium">{changes.length ? changes.length + (changes.length === 1 ? " UI change" : " UI changes") : "No visible UI changes"}</h3>
            {serviceChanged && <div className="space-y-1 text-xs">
              <div>Transcription service across apps</div>
              <div className="flex flex-wrap items-center gap-1"><span className="sr-only">From </span><del className="text-muted-foreground">{serviceName(provider)}</del>
                <ArrowRight size={14} /><span className="sr-only">to </span><ins className="no-underline">{serviceName(draft.provider)}</ins>
              </div>
            </div>}
            {changes.some(row => row.reset) && <p className="text-xs text-muted-foreground">Changing a view or wrapper may reset unsaved input or hide child controls.</p>}
            {changes.map(row => <div key={row.target} title={row.target} className="space-y-1 text-xs">
              <div>{row.label}</div>
              <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                <span className="sr-only">From </span><del>{row.before}</del><ArrowRight size={14} />
                <span className="sr-only">to </span><ins className="text-foreground no-underline">{row.after}</ins>
              </div>
            </div>)}
          </section>
          <Preview next={next} />
          {!!visible.length && <section className="grid min-w-0 gap-3">
            <h3 className="font-medium">Control ownership</h3>
            {visible.map(choice => {
              const picked = draft.edits.choose[choice.target];
              const label = property(choice.target);
              const field = choice.target.slice(choice.target.lastIndexOf(".") + 1);
              const automatic = picked ? "Automatic" : "Automatic · " + title(choice.selected);
              return <div key={choice.target} className="grid min-w-0 gap-1 text-xs">
                <span title={choice.target}>{label}</span>
                <Select value={picked ?? "auto"} onValueChange={owner => update({ target: choice.target, owner: owner === "auto" ? null : owner })}>
                  <SelectTrigger size="sm" aria-label={label} className="w-full min-w-0 rounded-lg text-xs">
                    <SelectValue className="min-w-0"><span className="truncate">{picked ? title(picked) : automatic}</span></SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto" className="*:min-w-0"><span className="whitespace-normal wrap-anywhere">{automatic}</span></SelectItem>
                    <SelectItem value="openwork">Restore OpenWork</SelectItem>
                    {choice.candidates.map(item => <SelectItem key={item.owner} value={item.owner} disabled={!item.visible} className="*:min-w-0">
                      <span className="whitespace-normal wrap-anywhere">{title(item.owner)} · {describe(item.value, field, item.owner)}{!item.visible && " · Inactive"}</span>
                    </SelectItem>)}
                  </SelectContent>
                </Select>
                {choice.conflict && <span role="status" className="text-muted-foreground">Multiple sources. Using OpenWork until you choose one.</span>}
                {picked && choice.selected !== picked && !choice.conflict && <span role="status">The selected source is inactive. Using OpenWork.</span>}
              </div>;
            })}
          </section>}
        </div>
      </div>
      <DialogFooter className="grid grid-cols-2 gap-2 max-sm:[&>button]:h-auto max-sm:[&>button]:min-h-8 max-sm:[&>button]:px-1 max-sm:[&>button]:whitespace-normal sm:flex">
        <Button size="sm" variant="ghost" onClick={() => update({ restore: true })}>Restore OpenWork UI</Button>
        <Button size="sm" variant="ghost" className="sm:me-auto" onClick={() => onChange({ ...draft, edits: defaultsFor(app), reset: true })}>App defaults</Button>
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" disabled={unavailable && serviceChanged} onClick={onApply}>Apply changes</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
