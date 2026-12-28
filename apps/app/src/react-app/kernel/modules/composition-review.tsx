import { compose, defaultsFor, diff, propose, type ClientApp, type Composition, type Decisions, type Edit } from "@openwork/ui/modules";
import { ArrowRight, Check, PanelTop, SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { glyph } from "./composition";

export type Draft = { revision: string; edits: Decisions; provider: string | null };

const properties: Record<string, string> = {
  "composer.button.voice.icon": "Microphone icon",
  "composer.button.voice.action": "Start recording",
  "composer.button.voice.render": "Microphone button",
  "composer.button.voice.label": "Microphone label",
  "sidebar.newSession.label": "New task label",
  "sidebar.newSession.icon": "New task icon",
};

function Preview({ next }: { next: Composition }) {
  const change = next.microphone;
  const Icon = glyph(typeof change.icon === "string" ? change.icon : undefined);
  const New = glyph(typeof next.newSession?.icon === "string" ? next.newSession.icon : undefined, SquarePen);
  return <section aria-label="Composition preview" className="rounded-xl border bg-sidebar px-3 py-2 text-sidebar-foreground">
    <h3 className="mb-1 text-xs font-medium text-muted-foreground">Sidebar preview</h3>
    <div className="flex items-center gap-2 py-1"><New size={15} />{next.newSession?.label ?? next.report.state.newSessionLabel}</div>
    {next.sidebar.filter(row => row.node.visible).map(({ item, node }) => {
      const Mark = glyph(typeof item.icon === "string" ? item.icon : undefined, PanelTop);
      return <div key={node.id} className="flex min-w-0 items-center gap-2 py-1">
        <Mark size={15} /><span className="truncate">{item.label}</span>
      </div>;
    })}
    <div className="mt-2 flex min-w-0 items-center gap-2 border-t py-2">
      <Icon size={16} />
      <span className="truncate">{change.render ? "Custom microphone" : change.label ?? "Dictate message"}</span>
    </div>
  </section>;
}

function readable(value: string | null) {
  if (!value) return "Absent";
  if (value.startsWith("{")) return JSON.parse(value).visible ? "Shown" : "Hidden";
  return value.replace(/^openwork \/ /, "OpenWork / ");
}

export function CompositionReview({ current, app, draft, installed, provider, onChange, onCancel, onApply }: {
  current: Composition; app: ClientApp; draft: Draft; installed: { name: string; source: string } | null; provider: string | null;
  onChange(value: Draft): void; onCancel(): void; onApply(): void;
}) {
  const next = compose(app, current.report.state, draft.edits);
  const { features, choices, sources } = next.report;
  const changes = diff(current.report.tree, next.report.tree);
  const serviceChanged = provider !== draft.provider;
  const unavailable = !!draft.provider && installed?.source !== draft.provider;
  const visible = choices.filter(choice => choice.candidates.some(item => item.visible) || draft.edits.choose[choice.target]);
  const title = (id: string) => id === "openwork" ? "OpenWork" : features.find(row => row.id === id)?.title ?? id;
  const update = (edit: Edit) => onChange({ ...draft, edits: propose(next.report, draft.edits, edit) });

  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
    <DialogContent className="grid max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 lg:max-w-3xl">
      <DialogHeader>
        <DialogTitle>Customize {app.name}</DialogTitle>
        <DialogDescription>Version {app.version} · Changes apply to this workspace on this device. Your account permissions stay the same.</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-5 overflow-y-auto px-1 pb-2 text-sm md:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {sources.map(source => <section key={source.id} className="border-b pb-3">
            <div className="mb-1 flex items-baseline gap-2">
              <h3 className="font-medium">{source.name}</h3>
              <span className="text-xs text-muted-foreground">{source.version}</span>
            </div>
            {features.filter(feature => feature.id.startsWith(source.id + "/")).map(feature =>
              <label className="flex cursor-pointer items-center gap-2 py-1.5" key={feature.id}>
                <Checkbox checked={feature.enabled} disabled={!!feature.error && !feature.enabled} onCheckedChange={enabled => update({ feature: feature.id, enabled })} />
                <span className="min-w-0 wrap-anywhere">{feature.id === source.id + "/main" ? "Enable " + source.name : title(feature.id)}</span>
                {feature.error && <span role="alert">{feature.error}</span>}
              </label>)}
          </section>)}
          {(installed || draft.provider) && <section className="space-y-1">
            <h3 className="font-medium">Transcription service</h3>
            <label className="flex items-center gap-2 py-1">
              <Checkbox checked={!!draft.provider}
                onCheckedChange={checked => onChange({ ...draft, provider: checked ? installed?.source ?? null : null })} />
              {unavailable ? "Service unavailable. Turn off to use device dictation." : installed?.name}
            </label>
            <p className="text-xs leading-relaxed text-muted-foreground">This sends up to 30 seconds of audio per clip and counts toward your member limit. It applies to the composer across apps in this workspace.</p>
          </section>}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Source files and requested access</summary>
            {sources.map(source => <section className="mt-3 grid gap-1 wrap-anywhere" key={source.id}>
              <h4 className="font-medium text-foreground">{source.name} · {source.entry}</h4>
              <span>{features.filter(f => f.id.startsWith(source.id + "/")).map(f => f.id).join(", ")}</span>
              <span>{source.permissions.join(", ") || "No service permissions"}</span>
            </section>)}
          </details>
        </div>
        <div className="min-w-0 space-y-4">
          <Preview next={next} />
          <section aria-live="polite" className="space-y-2">
            <h3 className="font-medium">{changes.length ? changes.length + (changes.length === 1 ? " UI change" : " UI changes") : "No visible UI changes"}</h3>
            {serviceChanged && <p className="text-xs">{draft.provider ? "Use the selected transcription service" : "Return to device dictation"}</p>}
            {!!changes.length && <div className="max-h-36 space-y-3 overflow-y-auto">
              {changes.map(row => <div key={row.target} title={row.target} className="space-y-1 text-xs wrap-anywhere">
                <div>{properties[row.target] ?? row.target}</div>
                <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                  <del>{readable(row.before)}</del><ArrowRight size={13} />
                  <ins className="text-foreground no-underline">{readable(row.after)}</ins>
                </div>
              </div>)}
            </div>}
          </section>
          {!!visible.length && <section className="grid gap-2 border-t pt-3">
            <h3 className="font-medium">Control ownership</h3>
            {visible.map(choice => {
              const picked = draft.edits.choose[choice.target] ?? "";
              return <label key={choice.target} className="grid min-w-0 gap-1 text-xs">
                <span title={choice.target}>{properties[choice.target] ?? choice.target}</span>
                <select aria-label={properties[choice.target] ?? choice.target} className="h-8 min-w-0 rounded-lg border bg-background px-2"
                  value={picked} onChange={event => update({ target: choice.target, owner: event.target.value || null })}>
                  <option value="">{picked ? "Automatic" : "Automatic · " + title(choice.selected)}</option>
                  <option value="openwork">Restore OpenWork</option>
                  {choice.candidates.map(item => <option key={item.owner} value={item.owner} disabled={!item.visible}>{title(item.owner)} · {item.owner}</option>)}
                </select>
                {choice.conflict && <span role="status" className="text-muted-foreground">Multiple sources. Using OpenWork until you choose one.</span>}
                {picked && choice.selected !== picked && <span role="status">The selected source is inactive. Using OpenWork.</span>}
                {picked && choice.selected === picked && <span className="flex items-center gap-1 text-muted-foreground"><Check size={12} />{title(picked)}</span>}
              </label>;
            })}
          </section>}
        </div>
      </div>
      <DialogFooter className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => update({ restore: true })}>Restore OpenWork UI</Button>
        <Button size="sm" variant="ghost" onClick={() => onChange({ ...draft, edits: defaultsFor(app) })}>App defaults</Button>
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="sm" disabled={unavailable && serviceChanged} onClick={onApply}>Apply changes</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
