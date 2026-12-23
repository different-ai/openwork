"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { DenButton } from "../../_components/ui/button";
import { DenCheckbox } from "../../_components/ui/checkbox";
import { DenNotice } from "../../_components/ui/notice";
import { DenTextarea } from "../../_components/ui/textarea";
import { getRequestError, requestJson } from "../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../_lib/org-scope";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { ItemSection } from "./item-list";

const endpoint = "/v1/org/gateway-ip-notifications";
const email = z.string().max(254).email();
const settings = z.object({ notifyAdmins: z.boolean(), contacts: z.array(email) });

export function GatewayIpNotifications({ orgId }: { orgId: string }) {
  const { runReauthableAction } = useOrgDashboard();
  const [saved, setSaved] = useState<z.infer<typeof settings> | null>(null);
  const [admins, setAdmins] = useState(true);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  function reset(value: z.infer<typeof settings>) {
    setSaved(value);
    setText(value.contacts.join("\n"));
    setAdmins(value.notifyAdmins);
  }

  useEffect(() => {
    let current = true;
    void requestJson(endpoint, { method: "GET", headers: { [ORG_SCOPE_HEADER]: orgId } }, 12_000)
      .then(({ response, payload }) => {
        if (!response.ok) throw new Error();
        if (current) reset(settings.parse(payload));
      }).catch(() => { if (current) setError("Could not load recipients. Refresh to try again."); });
    return () => { current = false; };
  }, [orgId]);

  const contacts = [...new Set(text.split(/[,\n]/).map(s => s.trim().toLowerCase()).filter(Boolean))];
  const dirty = saved && (admins !== saved.notifyAdmins || text !== saved.contacts.join("\n"));
  async function save() {
    if (busy || !dirty) return;
    if (contacts.length > 10) return setError("Enter up to 10 addresses.");
    if (!admins && !contacts.length) return setError("Add a recipient or keep owners and admins selected.");
    if (contacts.some(address => !email.safeParse(address).success)) return setError("Check each email address and enter one per line.");
    setBusy(true);
    setError("");
    try {
      await runReauthableAction("save-gateway-ip-notifications", async () => {
        const { response, payload } = await requestJson(endpoint, {
          method: "PUT", headers: { [ORG_SCOPE_HEADER]: orgId }, body: JSON.stringify({ notifyAdmins: admins, contacts }),
        }, 12_000);
        if (!response.ok) throw getRequestError(payload, response, "Could not save recipients. Try again.");
        reset(settings.parse(payload));
        setMessage("Recipients saved");
      });
    } catch {
      setError("Could not save recipients. Refresh and try again.");
    } finally { setBusy(false); }
  }

  return <ItemSection variant="rule" title="AI Gateway IP changes" testId="gateway-ip-notifications">
    {saved ? <form className="grid max-w-xl gap-3 py-3 text-[13px]" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="flex items-center gap-2">
        <DenCheckbox checked={admins} disabled={busy} onCheckedChange={value => { setAdmins(value); setError(""); setMessage(""); }} />
        Email organization owners and admins
      </label>
      <label className="grid gap-1.5">Additional recipients
        <DenTextarea rows={2} data-testid="gateway-ip-contacts" value={text} disabled={busy} placeholder="network@example.com" aria-describedby="ip-help"
          onChange={event => { setText(event.target.value); setError(""); setMessage(""); }} />
      </label>
      <p id="ip-help" className="text-[12px] text-[var(--dls-text-secondary)]">Add up to 10 email addresses or distribution lists, one per line. They’ll get notices about outbound IP changes without joining your organization.</p>
      <div className="flex items-center gap-3">
        <DenButton size="sm" type="submit" disabled={!dirty || busy}>{busy ? "Saving…" : "Save recipients"}</DenButton>
        <span role="status">{message}</span>
      </div>
    </form> : !error ? <p role="status">Loading recipients…</p> : null}
    {error ? <DenNotice tone="error" message={error} /> : null}
  </ItemSection>;
}
