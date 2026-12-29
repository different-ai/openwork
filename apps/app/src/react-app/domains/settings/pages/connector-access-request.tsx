/** @jsxImportSource react */
import { Fragment, useRef, useState } from "react";
import { Copy, Clock3, Check } from "lucide-react";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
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
  scope?: { baseUrl: string; organizationId: string; principalId: string | undefined; canRequest: boolean };
  organization: string;
  ownerName?: string;
  requests?: MemberRequests;
};

type RequestProps = { context: AccessRequestContext; name?: string; presetId?: string };

export function ConnectorAccessRequest(props: RequestProps) {
  const { scope, baseUrl, organization } = props.context;
  const requests = scope && !scope.canRequest ? undefined : props.context.requests;
  const target = JSON.stringify([
    baseUrl, scope?.baseUrl, scope?.organizationId, scope?.principalId, scope?.canRequest,
    organization, props.presetId, props.name,
  ]);
  return (
    <Fragment key={target}>
      <PublicPart path="library.accessRequest" value={{ mode: requests ? "send" : "copy" }}>
        {requests ? <SendAccessRequest {...props} requests={requests} /> : <CopyAccessRequest {...props} />}
      </PublicPart>
    </Fragment>
  );
}

function SendAccessRequest({ context, name, presetId = "custom", requests }: RequestProps & { requests: MemberRequests }) {
  const [open, setOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [error, setError] = useState(false);
  const hostSubmit = useHostSubmit();
  const app = name ?? customName.trim();
  const existing = matchingRequest(requests.items, presetId, app);
  const disabled = requests.busy || requests.failed || error || !app || Boolean(existing);
  const title = name ? t("extensions.request_access_named", { name }) : t("extensions.request_access");
  useLayoutProtection(open && !(name && existing));
  const submit = async () => {
    if (disabled) return;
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
    <PublicPart path="library.accessRequest.open" value={{ mode: "send" }}>
      <DialogTrigger render={<Button variant="outline" size="sm" aria-label={title} />}>
        {t("extensions.request_access")}
      </DialogTrigger>
    </PublicPart>
    <DialogContent data-testid="connector-access-request" className="sm:max-w-md">
      <PublicPart path="library.accessRequest.header" value={{ mode: "send" }}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("extensions.request_review", { organization: context.organization })}</DialogDescription>
        </DialogHeader>
      </PublicPart>
      <PublicPart path="library.accessRequest.form" value={{ mode: "send" }}>
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (hostSubmit.accepts(event)) void submit();
        }}>
          {!name && <PublicPart path="library.accessRequest.name" value={{ placeholder: t("extensions.request_custom_name") }}>
            {({ placeholder }) => (
              <Input required maxLength={100} value={customName} aria-label={t("extensions.request_custom_name")}
                placeholder={placeholder} onKeyDown={hostSubmit.enter} onChange={event => setCustomName(event.currentTarget.value)} />
            )}
          </PublicPart>}
          {existing && <RequestStatus status={existing.status} />}
          {(error || requests.failed) && <PublicPart path="library.accessRequest.error" value={{ mode: "send" }}>
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              {t(error ? "extensions.request_failed" : "extensions.request_unavailable")}
              <PublicPart path="library.accessRequest.retry" value={{ label: t("extensions.request_check") }}>
                {({ label }) => (
                  <Button variant="outline" size="sm" type="button" onClick={() => { setError(false); requests.retry(); }}>{label}</Button>
                )}
              </PublicPart>
            </div>
          </PublicPart>}
          <DialogFooter>
            <PublicPart path="library.accessRequest.cancel" value={{ mode: "send", label: t("common.cancel"), disabled: requests.busy }}>
              {({ label }) => <Button type="button" variant="outline" disabled={requests.busy} onClick={() => setOpen(false)}>{label}</Button>}
            </PublicPart>
            <PublicPart path="library.accessRequest.send" value={{ disabled, busy: requests.busy }}>
              <Button ref={hostSubmit.button} type="submit" disabled={disabled}>{t("extensions.request_send")}</Button>
            </PublicPart>
          </DialogFooter>
        </form>
      </PublicPart>
    </DialogContent>
  </Dialog>;
}

export function RequestStatus({ status }: { status: MemberRequests["items"][number]["status"] }) {
  return (
    <PublicPart path="library.accessRequest.status" value={{ status }}>
      <span role="status" data-request-status={status} className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={status === "approved" ? t("extensions.request_waiting") : undefined}>
        {status === "pending" && <Clock3 aria-hidden="true" className="size-3.5" />}
        {status === "approved" && <Check aria-hidden="true" className="size-3.5" />}
        {t(status === "pending" ? "extensions.request_pending" : status === "approved" ? "extensions.request_approved" : "extensions.request_declined")}
      </span>
    </PublicPart>
  );
}

function CopyAccessRequest({ context, name, presetId }: RequestProps) {
  const [copyFailed, setCopyFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const hostSubmit = useHostSubmit();
  const messageField = useRef<HTMLTextAreaElement>(null);
  useLayoutProtection(open);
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
      <PublicPart path="library.accessRequest.open" value={{ mode: "copy" }}>
        <DialogTrigger render={<Button variant="outline" size="sm" aria-label={title} />}>
          {t("extensions.request_access")}
        </DialogTrigger>
      </PublicPart>
      <DialogContent data-testid="connector-access-request" className="sm:max-w-md">
        <PublicPart path="library.accessRequest.header" value={{ mode: "copy" }}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{context.ownerName
              ? t("extensions.request_owner", { name: context.ownerName })
              : t("extensions.request_instructions")}</DialogDescription>
          </DialogHeader>
        </PublicPart>
        <PublicPart path="library.accessRequest.form" value={{ mode: "copy" }}>
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault();
            if (!hostSubmit.accepts(event)) return;
            const message = messageField.current?.value.trim();
            if (message) void copy(message);
          }}>
            <PublicPart path="library.accessRequest.message" value={{}}>
              <Textarea ref={messageField} required name="message" aria-label={title} defaultValue={[request, url].filter(Boolean).join("\n\n")} className="min-h-36 resize-y text-sm" />
            </PublicPart>
            {copyFailed && <PublicPart path="library.accessRequest.error" value={{ mode: "copy" }}>
              <p role="alert" className="text-sm text-destructive">{t("extensions.request_copy_failed")}</p>
            </PublicPart>}
            <DialogFooter>
              <PublicPart path="library.accessRequest.cancel" value={{ mode: "copy", label: t("common.cancel"), disabled: false }}>
                {({ label }) => <Button type="button" variant="outline" onClick={() => setOpen(false)}>{label}</Button>}
              </PublicPart>
              <PublicPart path="library.accessRequest.copy" value={{}}>
                <Button ref={hostSubmit.button} type="submit"><Copy />{t("extensions.request_copy")}</Button>
              </PublicPart>
            </DialogFooter>
          </form>
        </PublicPart>
      </DialogContent>
    </Dialog>
  );
}
