/** @jsxImportSource react */
import { useState } from "react";
import { Copy, Clock3, Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import { matchingRequest, type MemberRequests } from "../use-connector-requests";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { denConnectorSetupUrl } from "@/app/lib/den-dashboard-links";

export type AccessRequestContext = {
  baseUrl: string;
  organization: string;
  ownerName?: string;
  requests?: MemberRequests;
};

type RequestProps = { context: AccessRequestContext; name?: string; presetId?: string };

export function ConnectorAccessRequest(props: RequestProps) {
  const { requests } = props.context;
  if (!requests) return <CopyAccessRequest {...props} />;
  return <SendAccessRequest key={`${props.context.organization}:${props.presetId}:${props.name}`} {...props} requests={requests} />;
}

function SendAccessRequest({ context, name, presetId = "custom", requests }: RequestProps & { requests: MemberRequests }) {
  const [open, setOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [error, setError] = useState(false);
  const app = name ?? customName.trim();
  const existing = matchingRequest(requests.items, presetId, app);
  const title = name ? t("extensions.request_access_named", { name }) : t("extensions.request_access");
  const submit = async () => {
    if (!app || requests.busy || existing) return;
    setError(false);
    try {
      const result = await requests.submit({ presetId, name: app });
      setOpen(false);
      setCustomName("");
      if (result.status === "pending") toast.success(t("extensions.request_sent"));
    } catch {
      setError(true);
    }
  };
  if (name && existing) return <RequestStatus status={existing.status} />;
  return <Dialog open={open} onOpenChange={next => { if (!requests.busy) { setOpen(next); setError(false); } }}>
    <DialogTrigger render={<Button variant="outline" size="sm" aria-label={title} />}>
      {t("extensions.request_access")}
    </DialogTrigger>
    <DialogContent data-testid="connector-access-request" className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t("extensions.request_review", { organization: context.organization })}</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
        {!name && <Input required maxLength={100} value={customName} aria-label={t("extensions.request_custom_name")} placeholder={t("extensions.request_custom_name")} onChange={event => setCustomName(event.currentTarget.value)} />}
        {existing && <RequestStatus status={existing.status} />}
        {(error || requests.failed) && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          {t(error ? "extensions.request_failed" : "extensions.request_unavailable")}
          <Button variant="outline" size="sm" type="button" onClick={() => { setError(false); requests.retry(); }}>{t("extensions.request_check")}</Button>
        </div>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={requests.busy} onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={requests.busy || requests.failed || error || !app || Boolean(existing)}>{t("extensions.request_send")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function RequestStatus({ status }: { status: MemberRequests["items"][number]["status"] }) {
  return <span role="status" data-request-status={status} className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={status === "approved" ? t("extensions.request_waiting") : undefined}>
    {status === "pending" && <Clock3 aria-hidden="true" className="size-3.5" />}
    {status === "approved" && <Check aria-hidden="true" className="size-3.5" />}
    {t(status === "pending" ? "extensions.request_pending" : status === "approved" ? "extensions.request_approved" : "extensions.request_declined")}
  </span>;
}

function CopyAccessRequest({ context, name, presetId }: {
  context: AccessRequestContext;
  name?: string;
  presetId?: string;
}) {
  const [copyFailed, setCopyFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const title = name ? t("extensions.request_access_named", { name }) : t("extensions.request_access");
  const url = name && !presetId ? new URL("/dashboard/mcp-connections", context.baseUrl).toString()
    : denConnectorSetupUrl(context.baseUrl, presetId ?? "custom");
  const request = name ? t("extensions.request_message", { name, organization: context.organization })
    : t("extensions.request_custom", { organization: context.organization });
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setOpen(false);
      toast.success(t("extensions.request_copied"));
    } catch {
      setCopyFailed(true);
    }
  };
  return (
    <Dialog open={open} onOpenChange={next => { setOpen(next); setCopyFailed(false); }}>
      <DialogTrigger render={<Button variant="outline" size="sm" aria-label={title} />}>
        {t("extensions.request_access")}
      </DialogTrigger>
      <DialogContent data-testid="connector-access-request" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{context.ownerName
            ? t("extensions.request_owner", { name: context.ownerName })
            : t("extensions.request_instructions")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          const message = String(new FormData(event.currentTarget).get("message") ?? "").trim();
          if (message) void copy(message);
        }}>
          <Textarea required name="message" aria-label={title} defaultValue={[request, url].filter(Boolean).join("\n\n")} className="min-h-36 resize-y text-sm" />
          {copyFailed && <p role="alert" className="text-sm text-destructive">{t("extensions.request_copy_failed")}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
            <Button type="submit"><Copy />{t("extensions.request_copy")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
