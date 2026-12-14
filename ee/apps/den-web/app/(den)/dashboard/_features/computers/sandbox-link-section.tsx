import { sandboxLinkPortModeSchema, type SandboxLink, type SandboxLinkView, type SandboxUseStatus } from "@openwork/types/den/sandbox-link";
import { LockKeyhole } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { DenButton } from "../../../_components/ui/button";
import { DenInput } from "../../../_components/ui/input";
import { DenNotice } from "../../../_components/ui/notice";
import { DenSecretInput } from "../../../_components/ui/secret-input";
import { DenSelect } from "../../../_components/ui/select";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import { ConfirmDialog, DisclosureSection, ItemSection } from "../../_components/item-list";
import { ReadOnlyNotice } from "../../_components/scoped-setting";
import { hairline, secondaryText } from "./computer-parts";
import { SandboxLinkActionError, sandboxLinkLoadFailure, useRemoveSandboxLink, useSandboxLink, useSaveSandboxLink, useTestSandboxLink } from "./sandbox-link-data";
import {
  changeSandboxLinkDraft,
  makeSandboxLinkDraft,
  sandboxLinkKeyRequired,
  sandboxLinkManagedByConfig,
  sandboxLinkMaskedKeyLabel,
  sandboxLinkSectionState,
  sandboxLinkTestMessage,
  sandboxUseLabel,
  sandboxUseStateLabel,
  savedSandboxLinkInput,
  validateSandboxLinkDraft,
  type SandboxLinkDraft,
} from "./sandbox-link-presentation";

const fields = [
  { field: "url", label: "Address", testId: "sandbox-link-address" },
  { field: "projectId", label: "Project", testId: "sandbox-link-project" },
  { field: "template", label: "Template", testId: "sandbox-link-template" },
] as const;
const browserLinkLabels = { native: "Direct link", gateway: "Through the server" };
const rowClass = `grid min-h-12 items-center gap-2 border-b ${hairline} py-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] sm:gap-4`;
const labelClass = "text-[13px] font-medium text-[var(--dls-text-primary)]";
const stateClass = `text-[13px] ${secondaryText}`;
const errorClass = "text-[13px] text-[var(--ow-danger)]";
const actionRowClass = `flex min-h-12 flex-wrap items-center justify-end gap-2 border-b ${hairline} py-2`;

type Feedback = { message: string; field?: keyof SandboxLinkDraft; blocked?: boolean };
type ChangeDraft = <Field extends keyof SandboxLinkDraft>(field: Field, value: SandboxLinkDraft[Field]) => void;

function LinkRow({ label, htmlFor, children, testId }: { label: string; htmlFor?: string; children: ReactNode; testId?: string }) {
  return (
    <div className={rowClass} data-testid={testId}>
      {htmlFor ? <label htmlFor={htmlFor} className={labelClass}>{label}</label> : <span className={labelClass}>{label}</span>}
      <div className="min-w-0 [overflow-wrap:anywhere] sm:text-right">{children}</div>
    </div>
  );
}

function UsesHeading() {
  return <h3 className={`mt-5 border-b ${hairline} pb-1.5 ${labelClass}`}>What runs there</h3>;
}

function LinkSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading sandbox connection" data-testid="sandbox-link-loading">
      {[...fields.map(({ label }) => label), "Key"].map((label) => (
        <LinkRow key={label} label={label}><DenSkeleton className="h-8 w-full" /></LinkRow>
      ))}
      <div className={`flex min-h-12 items-center border-b ${hairline}`}><DenSkeleton className="h-4 w-32" /></div>
      <div className={`flex min-h-12 items-center justify-between gap-3 border-b ${hairline}`}>
        <DenSkeleton className="h-4 w-20" />
        <DenSkeleton className="h-8 w-28" />
      </div>
      <div className={actionRowClass}><DenSkeleton className="h-8 w-28" /></div>
      <UsesHeading />
      {Array.from({ length: 4 }, (_, index) => (
        <div className={rowClass} key={index}>
          <DenSkeleton className="h-4 w-36" />
          <DenSkeleton className="h-4 w-32 sm:justify-self-end" />
        </div>
      ))}
    </div>
  );
}

function LinkRows({ link }: { link: SandboxLink }) {
  return <>
    {fields.map(({ field, label }) => <LinkRow key={field} label={label}><span className={stateClass}>{link[field]}</span></LinkRow>)}
    <LinkRow label="Key"><span className={stateClass} data-testid="sandbox-link-key-saved">{sandboxLinkMaskedKeyLabel(link.hasApiKey)}</span></LinkRow>
  </>;
}

function LinkFields({ draft, savedLink, disabled, error, errorId, onChange }: {
  draft: SandboxLinkDraft;
  savedLink: SandboxLink | null;
  disabled: boolean;
  error: Feedback | null;
  errorId: string;
  onChange: ChangeDraft;
}) {
  const id = useId();
  const keyRequired = sandboxLinkKeyRequired(draft.url, savedLink);
  const keyHint = savedLink?.hasApiKey
    ? keyRequired ? "The address changed. Enter a key for the new address." : "Leave empty to keep the saved key."
    : null;
  const keyHintId = `${id}-key-hint`;
  const keyDescription = [keyHint ? keyHintId : null, error?.field === "apiKey" ? errorId : null].filter(Boolean).join(" ");
  return <>
    {fields.map(({ field, label, testId }) => (
      <LinkRow key={field} label={label} htmlFor={`${id}-${field}`}>
        <DenInput id={`${id}-${field}`} type={field === "url" ? "url" : "text"} value={draft[field]}
          placeholder={field === "url" ? "https://sandbox.example" : undefined} autoComplete="off" spellCheck={false} required disabled={disabled}
          onChange={(event) => onChange(field, event.target.value)} aria-invalid={error?.field === field || undefined}
          aria-describedby={error?.field === field ? errorId : undefined} data-testid={testId} />
      </LinkRow>
    ))}
    <LinkRow label="Key" htmlFor={`${id}-key`}>
      <DenSecretInput id={`${id}-key`} value={draft.apiKey} onChange={(value) => onChange("apiKey", value)}
        disabled={disabled} required={keyRequired} aria-invalid={error?.field === "apiKey" || undefined}
        aria-describedby={keyDescription || undefined} data-testid="sandbox-link-key" />
      {keyHint ? <p id={keyHintId} className={`mt-1 text-left text-[12px] ${secondaryText}`} data-testid="sandbox-link-key-hint">{keyHint}</p> : null}
    </LinkRow>
  </>;
}

function AdvancedFields({ draft, editing, disabled, error, errorId, open, onToggle, onChange }: {
  draft: SandboxLinkDraft;
  editing: boolean;
  disabled: boolean;
  error: Feedback | null;
  errorId: string;
  open: boolean;
  onToggle: () => void;
  onChange: ChangeDraft;
}) {
  const id = useId();
  return (
    <DisclosureSection label="Advanced options" open={open} onToggle={onToggle} testId="sandbox-link-advanced">
      <LinkRow label="Browser links" htmlFor={editing ? `${id}-browser-links` : undefined}>
        {editing ? (
          <DenSelect id={`${id}-browser-links`} value={draft.portMode} disabled={disabled} menuWidth="trigger" data-testid="sandbox-link-browser-links"
            onChange={(event) => {
              const parsed = sandboxLinkPortModeSchema.safeParse(event.target.value);
              if (parsed.success) onChange("portMode", parsed.data);
            }}>
            <option value="native">{browserLinkLabels.native}</option>
            <option value="gateway">{browserLinkLabels.gateway}</option>
          </DenSelect>
        ) : <span className={stateClass}>{browserLinkLabels[draft.portMode]}</span>}
      </LinkRow>
      <LinkRow label="Server version" htmlFor={editing ? `${id}-version` : undefined}>
        {editing ? (
          <DenInput id={`${id}-version`} value={draft.contractCommit} placeholder="Optional" disabled={disabled} autoComplete="off" spellCheck={false}
            onChange={(event) => onChange("contractCommit", event.target.value)} aria-invalid={error?.field === "contractCommit" || undefined}
            aria-describedby={error?.field === "contractCommit" ? errorId : undefined} data-testid="sandbox-link-version" />
        ) : <span className={stateClass}>{draft.contractCommit || "Not set"}</span>}
      </LinkRow>
    </DisclosureSection>
  );
}

function SandboxUses({ view }: { view: SandboxLinkView }) {
  const [open, setOpen] = useState(false);
  const technicalDetails = view.uses.filter(({ missing }) => missing.length > 0);
  return (
    <div data-testid="sandbox-link-uses">
      <UsesHeading />
      {view.uses.map((status) => (
        <LinkRow key={status.use} label={sandboxUseLabel(status.use)} testId="sandbox-link-use">
          <span className={stateClass}>{sandboxUseStateLabel(status, view.source)}</span>
        </LinkRow>
      ))}
      {technicalDetails.length > 0 ? (
        <DisclosureSection label="Technical details" open={open} onToggle={() => setOpen(!open)} testId="sandbox-link-technical-details">
          {technicalDetails.map(({ use, missing }: SandboxUseStatus) => (
            <LinkRow key={use} label={sandboxUseLabel(use)}>
              <code className={`font-mono text-xs ${secondaryText}`}>{missing.join(", ")}</code>
            </LinkRow>
          ))}
        </DisclosureSection>
      ) : null}
    </div>
  );
}

function LoadedSandboxLink({ orgId, view, canManage, refresh }: {
  orgId: string;
  view: SandboxLinkView;
  canManage: boolean;
  refresh: () => void;
}) {
  const save = useSaveSandboxLink(orgId);
  const test = useTestSandboxLink(orgId);
  const remove = useRemoveSandboxLink(orgId);
  const [draft, setDraft] = useState<SandboxLinkDraft | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<Feedback | null>(null);
  const [testResult, setTestResult] = useState<{ message: string; failed: boolean } | null>(null);
  const [changeStatus, setChangeStatus] = useState<"saved" | "removed" | null>(null);
  const [serverLock, setServerLock] = useState<"config" | "permission" | null>(null);
  const errorId = useId();
  const { mode, lock } = sandboxLinkSectionState(serverLock === "config" ? { ...view, managedBy: "config" } : view, canManage && serverLock !== "permission");
  const savedLink = mode === "saved" ? view.link : null;
  const busy = save.isPending || test.isPending || remove.isPending;
  const disabled = Boolean(lock) || busy;
  const editing = (mode === "empty" && lock !== "config") || (draft !== null && !lock);
  const inherited = mode === "deployment" && !editing;
  const form = editing ? draft ?? makeSandboxLinkDraft(savedLink) : makeSandboxLinkDraft(view.link);

  function updateDraft<Field extends keyof SandboxLinkDraft>(field: Field, value: SandboxLinkDraft[Field]) {
    setDraft((previous) => changeSandboxLinkDraft(previous ?? makeSandboxLinkDraft(savedLink), field, value));
    setError(null);
    setChangeStatus(null);
    setTestResult(null);
  }

  function toggleEditor(next: boolean) {
    setDraft(next ? makeSandboxLinkDraft(savedLink) : null);
    setAdvancedOpen(false);
    setError(null);
    setChangeStatus(null);
    setTestResult(null);
  }

  function showLock(failure: unknown): boolean {
    if (!(failure instanceof SandboxLinkActionError)) return false;
    const reason = failure.options?.blocked;
    if (reason !== "config" && reason !== "permission") return false;
    toggleEditor(false);
    setServerLock(reason);
    refresh();
    return true;
  }

  async function run(action: "save" | "test") {
    if (disabled) return;
    const values = editing ? validateSandboxLinkDraft(form, savedLink) : savedLink ? { input: savedSandboxLinkInput(savedLink) } : null;
    if (!values) return;
    setChangeStatus(null);
    setTestResult(null);
    if ("field" in values) {
      setError(values);
      if (values.field === "contractCommit") setAdvancedOpen(true);
      return;
    }
    setError(null);
    if (action === "test") {
      try {
        const result = await test.submit(values.input);
        setTestResult({ message: sandboxLinkTestMessage(result), failed: !result.ok });
      } catch (failure) {
        if (showLock(failure)) return;
        if (failure instanceof SandboxLinkActionError) {
          if (editing && failure.options?.field) setError({ message: failure.message, field: failure.options.field });
          else setTestResult({ message: failure.message, failed: !failure.options?.blocked });
        }
      }
      return;
    }
    try {
      await save.submit(values.input);
      toggleEditor(false);
      setChangeStatus("saved");
    } catch (failure) {
      if (showLock(failure)) return;
      if (failure instanceof SandboxLinkActionError) {
        setError({ message: failure.message, field: failure.options?.field, blocked: Boolean(failure.options?.blocked) });
      }
    }
  }

  async function removeConnection() {
    try {
      await remove.submit();
      toggleEditor(false);
      setChangeStatus("removed");
    } catch (failure) {
      if (!showLock(failure)) throw failure;
    }
  }

  const stateTestId = editing && mode !== "empty" ? "editing" : mode;
  const lockMessage = lock === "config" ? sandboxLinkManagedByConfig : "Changes to this connection aren't available here.";
  return (
    <div data-testid={`sandbox-link-${stateTestId}`} data-read-only={Boolean(lock) || undefined}>
      {lock ? (
        <div className="py-2" data-testid={lock === "config" ? "sandbox-link-config-lock" : "sandbox-link-read-only"}>
          {lock === "permission" ? <ReadOnlyNotice permission="organization.update" /> : <DenNotice tone="neutral" icon={LockKeyhole} message={lockMessage} />}
        </div>
      ) : null}
      <form noValidate aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (editing) void run("save"); }}>
        {inherited ? <p className={`py-3 ${stateClass}`} data-testid="sandbox-link-deployment-default">Set for every organization by this deployment.</p> : null}
        {editing ? <LinkFields draft={form} savedLink={savedLink} disabled={disabled} error={error} errorId={errorId} onChange={updateDraft} />
          : view.link ? <LinkRows link={view.link} /> : null}
        {editing || view.link ? (
          <AdvancedFields draft={form} editing={editing} disabled={disabled} error={error} errorId={errorId}
            open={advancedOpen} onToggle={() => setAdvancedOpen(!advancedOpen)} onChange={updateDraft} />
        ) : null}
        {error ? (
          <p id={errorId} role={error.blocked ? "status" : "alert"} className={`pt-2 ${error.blocked ? stateClass : errorClass}`} data-testid="sandbox-link-form-error">{error.message}</p>
        ) : null}
        {!inherited ? (
          <div className={`flex min-h-12 items-center justify-between gap-3 border-b ${hairline} py-2`}>
            <p role="status" className={`min-w-0 ${testResult?.failed ? errorClass : stateClass}`} data-testid="sandbox-link-test-result">
              {testResult?.message ?? "Not tested"}
            </p>
            <DenButton variant="secondary" size="sm" className="shrink-0" disabled={disabled || (!editing && !savedLink)} loading={test.isPending}
              aria-label="Test connection" onClick={() => void run("test")} data-testid="sandbox-link-test">Test connection</DenButton>
          </div>
        ) : null}
        <div className={actionRowClass}>
          {editing ? (
            <>
              {mode !== "empty" ? <DenButton key="cancel" variant="ghost" size="sm" disabled={disabled} onClick={() => toggleEditor(false)} data-testid="sandbox-link-cancel">Cancel</DenButton> : null}
              <DenButton key="save" type="submit" size="sm" disabled={disabled} loading={save.isPending} aria-label="Save connection" data-testid="sandbox-link-save">Save connection</DenButton>
            </>
          ) : inherited ? (
            <DenButton key="use-own" variant="secondary" size="sm" disabled={disabled} onClick={() => toggleEditor(true)} data-testid="sandbox-link-use-own">Use your own server</DenButton>
          ) : (
            <>
              <DenButton key="remove" variant="ghost" size="sm" disabled={disabled || !savedLink} onClick={() => setConfirming(true)} data-testid="sandbox-link-remove">Remove</DenButton>
              <DenButton key="edit" variant="secondary" size="sm" disabled={disabled || !savedLink} onClick={() => toggleEditor(true)} data-testid="sandbox-link-edit">Edit</DenButton>
            </>
          )}
        </div>
        {changeStatus ? (
          <p role="status" className={`py-3 ${stateClass}`} data-testid={changeStatus === "saved" ? "sandbox-link-save-success" : "sandbox-link-removed"}>
            {changeStatus === "saved" ? "Connection saved." : "Connection removed."}
          </p>
        ) : null}
      </form>
      <SandboxUses view={view} />
      <ConfirmDialog destructive confirm={confirming && !lock && savedLink ? {
        title: "Remove connection?",
        description: "If this deployment has a default server, new sandboxes will open there. Otherwise, new sandboxes will open on OpenWork's own servers, and sandboxes already opened on this server can't be reached until you save the connection again.",
        action: "Remove connection",
      } : null} onClose={() => setConfirming(false)} onConfirm={removeConnection} />
    </div>
  );
}

export function SandboxLinkSection({ orgId, canView, canManage }: { orgId: string; canView: boolean; canManage: boolean }) {
  const query = useSandboxLink(orgId, canView);
  const loadError = query.error instanceof SandboxLinkActionError ? query.error : null;
  const blocked = Boolean(loadError?.options?.blocked);
  const retry = () => void query.refetch();
  return (
    <div className="mt-6">
      <ItemSection variant="rule" title="Where sandboxes run" testId="sandbox-link-section">
        {!canView ? (
          <div className="py-2" data-testid="sandbox-link-view-lock"><ReadOnlyNotice permission="computers.view" /></div>
        ) : (
          <>
            {query.isError ? (
              <div className="py-2" data-testid="sandbox-link-load-error">
                <DenNotice tone={blocked ? "neutral" : "error"} icon={blocked ? LockKeyhole : undefined} presentation="inline"
                  message={loadError?.message ?? sandboxLinkLoadFailure}
                  action={<DenButton variant="secondary" size="sm" loading={query.isFetching} aria-label="Try again" onClick={retry} data-testid="sandbox-link-retry">Try again</DenButton>} />
              </div>
            ) : null}
            {query.data && !blocked ? <LoadedSandboxLink orgId={orgId} view={query.data} canManage={canManage} refresh={retry} />
              : !query.isError ? <LinkSkeleton /> : null}
          </>
        )}
      </ItemSection>
    </div>
  );
}
