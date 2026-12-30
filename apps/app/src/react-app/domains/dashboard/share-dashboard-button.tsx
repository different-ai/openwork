import { useRef, useState, type FormEvent } from "react";
import { Check, Loader2, Share2 } from "lucide-react";
import type { SavedAppSummary } from "@openwork/types/workflows";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAppsClient } from "../apps/use-apps";
import { DenApiError, readDenSettings } from "@/app/lib/den";
import { DenReauthNotice } from "../cloud/den-reauth-notice";

export function ShareDashboardButton({ apps }: { apps: SavedAppSummary[] }) {
  const { canManage } = useAppsClient();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  useLayoutProtection(open && canManage);
  const commitSession = useRef<(() => void) | null>(null);
  const close = () => {
    setOpen(false);
    const commit = commitSession.current;
    commitSession.current = null;
    commit?.();
  };
  if (!canManage) return null;
  return <Dialog open={open} onOpenChange={(next) => { if (!pending) { if (next) setOpen(true); else close(); } }}>
    <PublicPart path="catalog.sharing.dashboard.open" value={{ Icon: Share2, label: "Share" }}>
      {({ Icon, label }) => <Button variant="outline" onClick={() => setOpen(true)}><Icon className="size-4" />{label}</Button>}
    </PublicPart>
    {open ? <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <PublicPart path="catalog.sharing.dashboard.heading" value={{}}>
        <DialogHeader>
          <DialogTitle>Share your dashboard</DialogTitle>
          <DialogDescription>Choose artifacts to add to a teammate’s dashboard. They must belong to your organization.</DialogDescription>
        </DialogHeader>
      </PublicPart>
      <ShareDashboardForm apps={apps.filter((app) => app.canManage)} pending={pending} setPending={setPending} onClose={close}
        onVerifiedSession={(commit) => { commitSession.current = commit; }} />
    </DialogContent> : null}
  </Dialog>;
}

function ShareDashboardForm({ apps, pending, setPending, onClose, onVerifiedSession }: {
  apps: SavedAppSummary[];
  pending: boolean;
  setPending: (pending: boolean) => void;
  onClose: () => void;
  onVerifiedSession: (commit: () => void) => void;
}) {
  const { client, orgId } = useAppsClient();
  const [email, setEmail] = useState("");
  const [selected, setSelected] = useState(() => new Set(apps.map((app) => app.view.id)));
  const [shared, setShared] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  const [needsReauth, setNeedsReauth] = useState(false);
  const submitting = useRef(false);
  const verifiedClient = useRef<typeof client>(null);
  const submit = useHostSubmit();
  const disabled = pending || needsReauth;
  const recipientDisabled = disabled || shared.length > 0;
  const submitDisabled = disabled || !selected.size || !email.trim() || !client || !orgId;
  const share = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!submit.accepts(event) || submitDisabled || !client || submitting.current) return;
    await shareApps(verifiedClient.current ?? client);
  };
  const shareApps = async (sharingClient: NonNullable<typeof client>) => {
    if (!orgId) return;
    submitting.current = true;
    setPending(true);
    setNeedsReauth(false);
    setError(null);
    const settings = readDenSettings();
    try {
      for (const app of apps.filter((app) => selected.has(app.view.id) && !shared.includes(app.view.id))) {
        const current = readDenSettings();
        if (current.baseUrl !== settings.baseUrl || current.authToken !== settings.authToken || current.activeOrgId !== orgId) {
          throw new Error("Your account or workspace changed. Close this dialog and start sharing again.");
        }
        await sharingClient.shareSavedApp(orgId, app.view.id, email.trim());
        setShared((current) => [...current, app.view.id]);
      }
      setComplete(true);
    } catch (cause) {
      if (cause instanceof DenApiError && cause.status === 403 && cause.code === "reauth") {
        setNeedsReauth(true);
      } else {
        setError(cause instanceof Error ? cause.message : "Could not share these artifacts. Try again.");
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  if (!apps.length) return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">Add an artifact you manage to your dashboard first. Company artifacts and artifacts shared with you keep their existing access settings.</p>
    <PublicPart path="catalog.sharing.dashboard.done" value={{ label: "Done", complete: false }}>
      {({ label }) => <Button variant="outline" onClick={onClose}>{label}</Button>}
    </PublicPart>
  </div>;
  if (complete) return <div className="space-y-4">
    <p role="status" className="text-sm">Shared {shared.length} {shared.length === 1 ? "artifact" : "artifacts"} with {email.trim()}. They’ll appear when your teammate opens or reloads their dashboard.</p>
    <PublicPart path="catalog.sharing.dashboard.done" value={{ label: "Done", complete: true }}>
      {({ label }) => <Button onClick={onClose}>{label}</Button>}
    </PublicPart>
  </div>;
  return <form className="space-y-4" onSubmit={(event) => void share(event)}>
    <PublicPart path="catalog.sharing.dashboard.recipient" value={{ placeholder: "teammate@company.com", disabled: recipientDisabled }}>
      {({ placeholder }) => <label className="block space-y-2 text-sm font-medium">
        <span>Teammate’s email</span>
        <Input type="email" autoComplete="email" placeholder={placeholder} required maxLength={320} value={email}
          disabled={recipientDisabled} onKeyDown={submit.enter} onChange={(event) => setEmail(event.target.value)} />
      </label>}
    </PublicPart>
    <PublicPart path="catalog.sharing.dashboard.choices" value={{ count: apps.length, selected: selected.size, disabled }}>
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">Artifacts to share</legend>
        <div className="max-h-60 space-y-2 overflow-auto">
          {apps.map((app) => {
            const checked = selected.has(app.view.id);
            const sent = shared.includes(app.view.id);
            return <PublicPart key={app.view.id} path="catalog.sharing.dashboard.item" value={{ selected: checked, shared: sent, disabled: disabled || sent }}>
              <label className="flex items-center gap-3 rounded-lg border p-3 text-sm">
                <input type="checkbox" className="size-4" checked={checked} disabled={sent}
                  onChange={(event) => setSelected((current) => { const next = new Set(current); if (event.target.checked) next.add(app.view.id); else next.delete(app.view.id); return next; })} />
                <span className="min-w-0 flex-1 break-words">{app.view.title}</span>
                {sent ? <span className="flex items-center gap-1 text-xs"><Check className="size-3.5" />Shared</span> : null}
              </label>
            </PublicPart>;
          })}
        </div>
      </fieldset>
    </PublicPart>
    <p className="text-xs text-muted-foreground">Sharing gives view access to each artifact’s underlying workflow, its saved results, and other artifacts built from that workflow. Existing permissions stay in place. Company-managed artifacts are not included.</p>
    {error ? <p role="alert" className="text-sm text-destructive">{error} Artifacts marked Shared are already available to your teammate. Retry to share the remaining artifacts.</p> : null}
    {needsReauth ? <DenReauthNotice onVerified={async (nextClient, commit) => {
      verifiedClient.current = nextClient;
      onVerifiedSession(commit);
      await shareApps(nextClient);
    }} onCancel={() => setNeedsReauth(false)} /> : null}
    <div className="flex justify-end gap-2">
      <PublicPart path="catalog.sharing.dashboard.cancel" value={{ label: "Cancel", disabled: pending }}>
        {({ label }) => <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{label}</Button>}
      </PublicPart>
      <PublicPart path="catalog.sharing.dashboard.submit" value={{ disabled: submitDisabled, pending }}>
        <Button ref={submit.button} type="submit" disabled={submitDisabled}>
          {pending ? <><Loader2 className="size-4 animate-spin" />Sharing…</> : "Share artifacts"}
        </Button>
      </PublicPart>
    </div>
  </form>;
}
