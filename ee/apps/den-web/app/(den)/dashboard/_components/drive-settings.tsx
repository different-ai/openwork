"use client";

import { HardDrive, Lock } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { DenButton } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenSwitch } from "../../_components/ui/switch";
import { getRequestError, requestJson } from "../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { ItemRow, ItemRowsSkeleton, ItemSection } from "./item-list";

const GiB = 1024 ** 3;
const connection = z.object({
  revision: z.string().nullable(), endpoint: z.string(), region: z.string(), bucket: z.string(), prefix: z.string(),
  pathStyle: z.boolean(), directUploads: z.boolean(), quotaBytes: z.number(), enabled: z.boolean(),
});
type Connection = z.infer<typeof connection>;
const initial: Connection = {
  revision: null, endpoint: "", region: "us-east-1", bucket: "", prefix: "openwork",
  pathStyle: true, directUploads: false, quotaBytes: 10 * GiB, enabled: true,
};
const inputClass = "!h-9 !px-3 !text-[13px]";
const labelClass = "grid min-w-0 gap-1.5 text-[13px] text-[var(--dls-text-primary)]";

async function settings(orgId: string, input?: Connection & { accessKeyId?: string; secretAccessKey?: string }) {
  const { response, payload } = await requestJson("/v1/org/drive", {
    method: input ? "PUT" : "GET", headers: { [ORG_SCOPE_HEADER]: orgId },
    ...(input && { body: JSON.stringify(input) }),
  }, 60_000);
  if (!response.ok) throw getRequestError(payload, response, "Couldn’t check storage. Try again.");
  return z.object({ connection: connection.nullable() }).parse(payload).connection;
}

export function DriveSettings({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const { refreshOrgData, runReauthableAction } = useOrgDashboard();
  const [saved, setSaved] = useState<Connection | null>();
  const [draft, setDraft] = useState<Connection | null>(null);
  const [accessKeyId, setAccessKey] = useState("");
  const [secretAccessKey, setSecretKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!canEdit) return;
    let active = true;
    setError("");
    void settings(orgId).then(value => { if (active) setSaved(value); })
      .catch(() => { if (active) setError("Couldn’t load storage settings."); });
    return () => { active = false; };
  }, [orgId, canEdit, attempt]);

  function close() {
    setDraft(null);
    setAccessKey("");
    setSecretKey("");
    setError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      await runReauthableAction("personal-drives", async () => {
        const result = await settings(orgId, {
          ...draft, accessKeyId: accessKeyId.trim() || undefined, secretAccessKey: secretAccessKey || undefined,
        });
        setSaved(result);
        close();
        setStatus(result?.enabled ? "Connection verified. Personal drives are on." : "Drives are off. Stored files are unchanged.");
        await refreshOrgData();
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t save Drive settings. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="personal-drives" tabIndex={-1} className="mt-6 scroll-mt-12">
      <ItemSection title="Personal drives" variant="rule" testId="personal-drives-settings">
        {!canEdit ? <DenNotice tone="neutral" presentation="inline" icon={Lock} message="Only people who can edit organization settings can connect storage." /> : null}
        {canEdit && saved === undefined && !error ? <ItemRowsSkeleton label="Loading storage settings" rows={1} /> : null}
        {saved !== undefined && !draft ? <ItemRow
          logo={<HardDrive size={16} />} title={saved ? saved.bucket + (saved.prefix ? "/" + saved.prefix : "") : "S3-compatible storage"}
          description={saved ? `${saved.enabled ? "On" : "Off"} · ${saved.quotaBytes / GiB} GiB per member` : "Not connected"}
          action={<DenButton size="sm" variant="secondary" onClick={() => { setStatus(""); setDraft(saved ?? initial); }}>
            {saved ? "Edit connection" : "Connect storage"}
          </DenButton>}
        /> : null}
        {draft ? <form onSubmit={save} className="grid gap-4 pt-4">
          <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <label className={labelClass}>Endpoint
              <DenInput type="url" required placeholder="https://s3.us-east-1.amazonaws.com" className={inputClass}
                value={draft.endpoint} onChange={e => setDraft({ ...draft, endpoint: e.target.value })} />
            </label>
            <label className={labelClass}>Region
              <DenInput required className={inputClass} value={draft.region} onChange={e => setDraft({ ...draft, region: e.target.value })} />
            </label>
            <label className={labelClass}>Bucket
              <DenInput required className={inputClass} value={draft.bucket} onChange={e => setDraft({ ...draft, bucket: e.target.value })} />
            </label>
            <label className={labelClass}>Folder path
              <DenInput className={inputClass} placeholder="Bucket root" value={draft.prefix} onChange={e => setDraft({ ...draft, prefix: e.target.value })} />
            </label>
            <div className={labelClass}>
              <label htmlFor="drive-access-key">Access key ID</label>
              <DenSecretInput id="drive-access-key" value={accessKeyId} onChange={setAccessKey} autoComplete="off"
                required={!saved || !!secretAccessKey} placeholder={saved ? "Saved" : ""} />
            </div>
            <div className={labelClass}>
              <label htmlFor="drive-secret-key">Secret access key</label>
              <DenSecretInput id="drive-secret-key" value={secretAccessKey} onChange={setSecretKey} autoComplete="new-password"
                required={!saved || !!accessKeyId} placeholder={saved ? "Saved" : ""} />
            </div>
          </fieldset>
          <div className="divide-y divide-[var(--den-list-line)]">
            <ItemRow title={<label htmlFor="drive-limit">Storage per member (GiB)</label>} action={
              <DenInput type="number" required min="1" max="1024" id="drive-limit" disabled={busy} className={inputClass + " !w-24"}
                value={draft.quotaBytes / GiB || ""} onChange={e => setDraft({ ...draft, quotaBytes: Number(e.target.value) * GiB })} />
            } />
            <ItemRow title="Direct uploads" description={draft.directUploads ? "Browsers upload to storage using signed links. Bucket CORS must allow PUT." : "Uploads go through OpenWork."}
              wrapDescription action={<DenSwitch aria-label="Direct uploads" checked={draft.directUploads} disabled={busy} onChange={directUploads => setDraft({ ...draft, directUploads })} />} />
            <ItemRow title="Path-style requests" description={draft.pathStyle ? "Bucket in the URL path" : "Bucket in the hostname"}
              action={<DenSwitch aria-label="Path-style requests" checked={draft.pathStyle} disabled={busy} onChange={pathStyle => setDraft({ ...draft, pathStyle })} />} />
            <ItemRow title="Enable personal drives" description={draft.enabled ? "Each member gets a private My Drive." : "Existing files stay in storage."}
              action={<DenSwitch aria-label="Enable personal drives" checked={draft.enabled} disabled={busy} onChange={enabled => setDraft({ ...draft, enabled })} />} />
          </div>
          <div className="flex justify-end gap-2">
            <DenButton size="sm" variant="ghost" type="button" disabled={busy} onClick={close}>Discard</DenButton>
            <DenButton size="sm" type="submit" loading={busy}>{!draft.enabled && saved ? "Save changes" : "Test and save"}</DenButton>
          </div>
        </form> : null}
        {status ? <DenNotice tone="success" presentation="inline" message={status} /> : null}
        {error ? <DenNotice tone="error" presentation="inline" message={error} action={saved === undefined
          ? <DenButton size="sm" variant="secondary" onClick={() => setAttempt(n => n + 1)}>Try again</DenButton> : null} /> : null}
      </ItemSection>
    </section>
  );
}
