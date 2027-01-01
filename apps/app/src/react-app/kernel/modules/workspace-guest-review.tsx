import { useState } from "react";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { rights, type GuestPreview, type GuestReviewProps } from "@openwork/types/extension-workspace";
import { Button } from "@/components/ui/button";

function actions(access: Parameters<typeof rights>[0]) {
  const allowed = rights(access);
  if (!allowed.length) return "No access";
  return new Intl.ListFormat("en").format(["View", allowed.includes("create") && "add",
    allowed.includes("update") && "edit", allowed.includes("delete") && "delete"].filter((item): item is string => !!item));
}

function scope(path: readonly string[]) {
  return path.length === 1 ? "All records" : path.slice(1).join(" / ");
}

function Summary({ preview, access, editing }: { preview: GuestPreview; access: GuestReviewProps["access"]; editing: boolean }) {
  const { page, sponsor, expiresAt, replace, ended } = preview;
  const paths = new Set(page.rows.map(row => JSON.stringify(row.path)));
  const defaults = typeof access === "string" ? [] : access.resources.filter(rule => !paths.has(JSON.stringify(rule.path)));
  return <PublicPart path="app.workspace.guest.summary" value={{}}>
    <section aria-label="Guest preview" className="grid gap-3 break-words rounded-xl border p-4 text-sm">
      <div className="grid gap-1">
        <h2>{page.name}</h2>
        <p>For {preview.email} · Sponsored by {sponsor.name}</p>
        <p>{editing ? "Expires " : "If confirmed now, expires "}{new Date(expiresAt).toLocaleString()}.</p>
        <p className="text-xs text-muted-foreground">The guest must verify this email. No member list or shared chat is included. Each allowed item includes all its fields and later edits.</p>
      </div>
      {replace && <p role="alert">Replacing the invitation will stop the existing link immediately.</p>}
      {ended > 0 && <p role="status">An update ended {ended} previous {ended === 1 ? "link" : "links"}. A new link must be shared separately.</p>}
      {typeof access === "string" ? <p>All current and future {access} · Read only</p>
        : defaults.length ? <div className="grid gap-1">
          <strong>Rules for current and future items</strong>
          <p>Each rule includes nested items unless a more specific rule changes their access.</p>
          {defaults.map(rule => <p key={JSON.stringify(rule.path)} className="[overflow-wrap:anywhere]">
            {scope(rule.path)} · {actions(rule.access)}
          </p>)}
        </div> : <p>Selected items and anything nested under them, including future additions.</p>}
      {page.creatable.length > 0 && <p>Can add items to {page.creatable.map(scope).join(", ")}.</p>}
      <strong>Visible now · {page.rows.length}</strong>
      {page.rows.map(row => <PublicPart key={row.id} path="app.workspace.guest.record" value={{}}>
        <div className="grid min-w-0 gap-1 border-t pt-3">
          <p className="font-medium">{scope(row.path.slice(0, -1))} · {[
            "View", row.canUpdate && "Edit", row.canDelete && "Delete",
          ].filter(Boolean).join(" · ")}</p>
          <dl className="grid gap-1">
            {Object.entries(row.data).map(([name, value]) => <div key={name} className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value === "" ? '""' : String(value)}</dd>
            </div>)}
          </dl>
        </div>
      </PublicPart>)}
    </section>
  </PublicPart>;
}

export function GuestReview(props: GuestReviewProps) {
  const { space, access, email, linkId } = props;
  if (!space.canInvite || !space.current || (typeof access !== "string" && !space.canInviteToApp)) return null;
  const key = JSON.stringify([space.memberId, space.current.id, email, access, linkId]);
  return <PublicPart path="app.workspace.guest.review" value={{ label: "Guest invitation" }}>
    {({ label }) => <div role="group" aria-label={label}><ReviewForm key={key} {...props} /></div>}
  </PublicPart>;
}

function ReviewForm({ space, email, access, linkId, disabled, onPendingChange, onSaved }: GuestReviewProps) {
  const [checked, show] = useState<GuestPreview>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  useLayoutProtection(busy);
  if (!space.current) return null;
  const preview = checked?.revision === space.current.revision ? checked : null;
  const unavailable = !!disabled || !email.trim() || busy;
  async function run() {
    if (unavailable) return;
    wait(true);
    report("");
    try {
      onPendingChange?.(true);
      if (!preview) show(await space.previewGuest(email.trim(), access, linkId));
      else {
        await preview.confirm();
        show(undefined);
        onSaved();
      }
    } catch (cause) {
      show(undefined);
      report(cause instanceof Error ? cause.message : "Check this invitation again.");
    } finally {
      wait(false);
      onPendingChange?.(false);
    }
  }
  return <div className="grid min-w-0 gap-3">
    {error && <p role="alert">{error}</p>}
    {checked && !preview && <p role="status">The invitation or workspace changed. Review the new preview before sharing.</p>}
    {preview ? <>
      <Summary preview={preview} access={access} editing={!!linkId} />
      <div className="flex flex-wrap gap-2">
        <PublicPart path="app.workspace.guest.confirm" value={{ disabled: unavailable }}>
          <Button size="sm" disabled={unavailable} onClick={() => void run()}>
            {linkId ? "Confirm guest changes" : preview.replace ? "Replace guest link" : "Create guest link"}
          </Button>
        </PublicPart>
        <PublicPart path="app.workspace.guest.cancel" value={{ label: "Back to editing", disabled: busy }}>
          {({ label }) => <Button size="sm" variant="outline" disabled={busy} onClick={() => show(undefined)}>{label}</Button>}
        </PublicPart>
      </div>
    </> : <PublicPart path="app.workspace.guest.preview" value={{ label: "Preview guest access", disabled: unavailable }}>
      {({ label }) => <Button className="justify-self-start" size="sm" variant="secondary" disabled={unavailable}
        onClick={() => void run()}>{label}</Button>}
    </PublicPart>}
  </div>;
}
