import { useId, useState, type ReactNode } from "react";
import { workbotDifferentlyPortModeSchema, type WorkbotDifferentlyConnection } from "@openwork/types/den/workbot-differently";
import { DenButton } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenSelect } from "../../_components/ui/select";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { ConfirmDialog, DisclosureSection } from "./item-list";
import {
  DifferentlyActionError,
  useRemoveWorkbotDifferentlyConnection,
  useSaveWorkbotDifferentlyConnection,
  useTestWorkbotDifferentlyConnection,
  useWorkbotDifferentlyConnection,
} from "./workbot-differently-data";
import {
  differentlyDraft,
  differentlyKeyRequired,
  differentlyMaskedKeyLabel,
  differentlySavedInput,
  differentlyTestMessage,
  sameDifferentlyAddress,
  validateDifferentlyDraft,
  type DifferentlyDraft,
} from "./workbot-differently-presentation";

const connectionLabels = { url: "Address", projectId: "Project", template: "Template", apiKey: "Key" } as const;
const browserLinkLabels = { native: "Direct link", gateway: "Through the server" } as const;
const rowClass = "grid min-h-12 items-center gap-2 py-1.5 sm:grid-cols-[minmax(8rem,1fr)_minmax(0,20rem)] sm:gap-4";
const labelClass = "text-[13px] font-medium text-gray-900";

type Feedback = { message: string; field?: keyof DifferentlyDraft; blocked?: boolean };

function ConnectionRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className={rowClass}>
      {htmlFor ? <label htmlFor={htmlFor} className={labelClass}>{label}</label> : <span className={labelClass}>{label}</span>}
      <div className="min-w-0 sm:text-right">{children}</div>
    </div>
  );
}

function ConnectionValue({ children, testId }: { children: ReactNode; testId?: string }) {
  return <span className="text-[13px] text-gray-900 [overflow-wrap:anywhere]" data-testid={testId}>{children}</span>;
}

function ConnectionSkeleton() {
  return (
    <div aria-busy="true" className="px-6" data-testid="workbot-differently-loading">
      <div className="divide-y divide-gray-100">
        {Object.values(connectionLabels).map((label) => (
          <ConnectionRow key={label} label={label}><DenSkeleton className="h-8 w-full" /></ConnectionRow>
        ))}
      </div>
      <div className="flex min-h-12 items-center border-y border-gray-100"><DenSkeleton className="h-4 w-32" /></div>
      <div className="flex min-h-12 items-center justify-between gap-3 border-b border-gray-100">
        <DenSkeleton className="h-4 w-20" />
        <DenSkeleton className="h-8 w-28" />
      </div>
      <div className="flex min-h-12 items-center justify-end"><DenSkeleton className="h-8 w-28" /></div>
    </div>
  );
}

function ConnectionEditor({ draft, connection, disabled, error, errorId, onChange }: {
  draft: DifferentlyDraft;
  connection: WorkbotDifferentlyConnection | null;
  disabled: boolean;
  error: Feedback | null;
  errorId: string;
  onChange: <Field extends keyof DifferentlyDraft>(field: Field, value: DifferentlyDraft[Field]) => void;
}) {
  const id = useId();
  const keyRequired = differentlyKeyRequired(draft.url, connection);
  const keyHint = connection?.hasApiKey
    ? keyRequired ? "The address changed. Enter a key for the new address." : "Leave empty to keep the saved key."
    : null;
  const keyHintId = `${id}-key-hint`;
  const keyDescription = error?.field === "apiKey" ? `${keyHint ? `${keyHintId} ` : ""}${errorId}` : keyHint ? keyHintId : undefined;
  return (
    <div className="divide-y divide-gray-100">
      {(["url", "projectId", "template"] as const).map((field) => (
        <ConnectionRow key={field} label={connectionLabels[field]} htmlFor={`${id}-${field}`}>
          <DenInput
            id={`${id}-${field}`}
            type={field === "url" ? "url" : "text"}
            value={draft[field]}
            placeholder={field === "url" ? "https://differently.example" : undefined}
            autoComplete="off"
            spellCheck={false}
            required
            disabled={disabled}
            onChange={(event) => onChange(field, event.target.value)}
            aria-invalid={error?.field === field || undefined}
            aria-describedby={error?.field === field ? errorId : undefined}
            data-testid={`workbot-differently-${field === "projectId" ? "project" : field === "url" ? "address" : "template"}`}
          />
        </ConnectionRow>
      ))}
      <ConnectionRow label={connectionLabels.apiKey} htmlFor={`${id}-key`}>
        <DenSecretInput
          id={`${id}-key`}
          value={draft.apiKey}
          onChange={(value) => onChange("apiKey", value)}
          disabled={disabled}
          required={keyRequired}
          aria-invalid={error?.field === "apiKey" || undefined}
          aria-describedby={keyDescription}
          data-testid="workbot-differently-key"
        />
        {keyHint ? <p id={keyHintId} className="mt-1 text-left text-[12px] text-gray-600" data-testid="workbot-differently-key-hint">{keyHint}</p> : null}
      </ConnectionRow>
    </div>
  );
}

function LoadedConnection({ orgId, connection, canManage }: {
  orgId: string;
  connection: WorkbotDifferentlyConnection | null;
  canManage: boolean;
}) {
  const save = useSaveWorkbotDifferentlyConnection(orgId);
  const test = useTestWorkbotDifferentlyConnection(orgId);
  const remove = useRemoveWorkbotDifferentlyConnection(orgId);
  const [draft, setDraft] = useState<DifferentlyDraft | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<Feedback | null>(null);
  const [testResult, setTestResult] = useState<{ message: string; failed: boolean } | null>(null);
  const [changeStatus, setChangeStatus] = useState<"saved" | "removed" | null>(null);
  const id = useId();
  const errorId = `${id}-error`;
  const versionId = `${id}-version`;
  const portModeId = `${id}-port-mode`;
  const busy = save.isPending || test.isPending || remove.isPending;
  const disabled = !canManage || busy;
  const editing = !connection || draft !== null;
  const form = draft ?? differentlyDraft(connection);

  function updateDraft<Field extends keyof DifferentlyDraft>(field: Field, value: DifferentlyDraft[Field]) {
    setDraft((previous) => {
      const current = previous ?? differentlyDraft(connection);
      const next = { ...current, [field]: value };
      if (field === "url" && !sameDifferentlyAddress(current.url, next.url)) next.apiKey = "";
      return next;
    });
    setError(null);
    setChangeStatus(null);
    setTestResult(null);
  }

  function toggleEditor(next: boolean) {
    setDraft(next ? differentlyDraft(connection) : null);
    setAdvancedOpen(false);
    setError(null);
    setChangeStatus(null);
    setTestResult(null);
  }

  async function run(action: "save" | "test") {
    if (disabled) return;
    const values = editing || !connection ? validateDifferentlyDraft(form, connection) : { input: differentlySavedInput(connection) };
    if ("field" in values) {
      setError(values);
      if (values.field === "contractCommit") setAdvancedOpen(true);
      return;
    }
    setError(null);
    if (action === "test") {
      try {
        const result = await test.submit(values.input);
        setTestResult({ message: differentlyTestMessage(result), failed: !result.ok });
      } catch (failure) {
        if (failure instanceof DifferentlyActionError) setTestResult({ message: failure.message, failed: !failure.blocked });
      }
      return;
    }
    try {
      await save.submit(values.input);
      toggleEditor(false);
      setChangeStatus("saved");
    } catch (failure) {
      if (failure instanceof DifferentlyActionError) setError(failure);
    }
  }

  async function removeConnection() {
    await remove.submit();
    toggleEditor(false);
    setChangeStatus("removed");
  }

  return (
    <div className="px-6" data-testid={editing ? connection ? "workbot-differently-editing" : "workbot-differently-empty" : "workbot-differently-saved"} data-read-only={!canManage || undefined}>
      <form noValidate onSubmit={(event) => { event.preventDefault(); if (editing) void run("save"); }}>
        {editing || !connection ? (
          <ConnectionEditor draft={form} connection={connection} disabled={disabled} error={error} errorId={errorId} onChange={updateDraft} />
        ) : (
          <div className="divide-y divide-gray-100">
            <ConnectionRow label={connectionLabels.url}><ConnectionValue>{connection.url}</ConnectionValue></ConnectionRow>
            <ConnectionRow label={connectionLabels.projectId}><ConnectionValue>{connection.projectId}</ConnectionValue></ConnectionRow>
            <ConnectionRow label={connectionLabels.template}><ConnectionValue>{connection.template}</ConnectionValue></ConnectionRow>
            <ConnectionRow label={connectionLabels.apiKey}><ConnectionValue testId="workbot-differently-key-saved">{differentlyMaskedKeyLabel(connection.hasApiKey)}</ConnectionValue></ConnectionRow>
          </div>
        )}
        <DisclosureSection label="Advanced options" open={advancedOpen} onToggle={() => setAdvancedOpen(!advancedOpen)} testId="workbot-differently-advanced">
          <div className="divide-y divide-gray-100">
            <ConnectionRow label="Browser links" htmlFor={editing ? portModeId : undefined}>
              {editing ? (
                <DenSelect id={portModeId} value={form.portMode} disabled={disabled} menuWidth="trigger" data-testid="workbot-differently-browser-links" onChange={(event) => {
                  const parsed = workbotDifferentlyPortModeSchema.safeParse(event.target.value);
                  if (parsed.success) updateDraft("portMode", parsed.data);
                }}>
                  <option value="native">{browserLinkLabels.native}</option>
                  <option value="gateway">{browserLinkLabels.gateway}</option>
                </DenSelect>
              ) : <ConnectionValue>{browserLinkLabels[form.portMode]}</ConnectionValue>}
            </ConnectionRow>
            <ConnectionRow label="Server version" htmlFor={editing ? versionId : undefined}>
              {editing ? (
                <DenInput id={versionId} value={form.contractCommit} placeholder="Optional" disabled={disabled} autoComplete="off" spellCheck={false}
                  onChange={(event) => updateDraft("contractCommit", event.target.value)} aria-invalid={error?.field === "contractCommit" || undefined}
                  aria-describedby={error?.field === "contractCommit" ? errorId : undefined} data-testid="workbot-differently-version" />
              ) : <ConnectionValue>{form.contractCommit || "Not set"}</ConnectionValue>}
            </ConnectionRow>
          </div>
        </DisclosureSection>
        {error ? (
          <p id={errorId} role={error.blocked ? "status" : "alert"} className={error.blocked ? "pt-2 text-[13px] text-gray-600" : "pt-2 text-[13px] text-red-700"} data-testid="workbot-differently-form-error">{error.message}</p>
        ) : null}
        <div className="flex min-h-12 items-center justify-between gap-3 border-b border-gray-100 py-2">
          <p role="status" className={testResult?.failed ? "min-w-0 text-[13px] text-red-700" : "min-w-0 text-[13px] text-gray-600"} data-testid="workbot-differently-test-result">
            {testResult?.message ?? "Not tested"}
          </p>
          <DenButton variant="secondary" size="sm" className="shrink-0" disabled={disabled} loading={test.isPending} aria-busy={test.isPending} aria-label="Test connection"
            onClick={() => void run("test")} data-testid="workbot-differently-test">Test connection</DenButton>
        </div>
        <div className="flex min-h-12 flex-wrap items-center justify-end gap-2 py-2">
          {editing ? (
            <>
              {connection && <DenButton key="cancel" variant="ghost" size="sm" disabled={disabled} onClick={() => toggleEditor(false)} data-testid="workbot-differently-cancel">Cancel</DenButton>}
              <DenButton key="save" type="submit" size="sm" disabled={disabled} loading={save.isPending} aria-label="Save connection" data-testid="workbot-differently-save">Save connection</DenButton>
            </>
          ) : (
            <>
              <DenButton key="remove" variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirming(true)} data-testid="workbot-differently-remove">Remove</DenButton>
              <DenButton key="edit" variant="secondary" size="sm" disabled={disabled} onClick={() => toggleEditor(true)} data-testid="workbot-differently-edit">Edit</DenButton>
            </>
          )}
        </div>
        {changeStatus ? (
          <p role="status" className="border-t border-gray-100 py-3 text-[13px] text-gray-600" data-testid={`workbot-differently-${changeStatus === "saved" ? "save-success" : "removed"}`}>
            {changeStatus === "saved" ? "Saved. New computers open on this server." : "Removed. New computers open in the default place."}
          </p>
        ) : null}
      </form>
      <ConfirmDialog destructive confirm={confirming && canManage && connection ? {
        title: "Remove connection?",
        description: "New computers will open in the default place. Computers already opened on this server can't be reached until you save the connection again.",
        action: "Remove connection",
      } : null} onClose={() => setConfirming(false)} onConfirm={removeConnection} />
    </div>
  );
}

export function WorkbotDifferentlySection({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const id = useId();
  const query = useWorkbotDifferentlyConnection(orgId);
  return (
    <section className="overflow-hidden rounded-2xl border border-gray-100 bg-white" aria-labelledby={id} data-testid="workbot-differently-section">
      <h2 id={id} className="border-b border-gray-100 px-6 py-3 text-[13px] font-medium text-gray-900">Where computers run</h2>
      {query.data ? (
        <LoadedConnection orgId={orgId} connection={query.data.connection} canManage={canManage} />
      ) : query.isError ? (
        <div className="px-6 py-2" data-testid="workbot-differently-load-error">
          <DenNotice tone={query.error instanceof DifferentlyActionError && query.error.blocked ? "neutral" : "error"} presentation="inline"
            message={query.error instanceof DifferentlyActionError ? query.error.message : "Couldn't load the computer connection."}
            action={<DenButton variant="secondary" size="sm" loading={query.isFetching} aria-label="Try again" onClick={() => void query.refetch()} data-testid="workbot-differently-retry">Try again</DenButton>} />
        </div>
      ) : <ConnectionSkeleton />}
    </section>
  );
}
