"use client";

import { COMPACT_INPUT_CLASS } from "../../_components/ui/dashboard-styles";
import {
  ORGANIZATION_WEB_ORIGIN_LIMIT,
  normalizeExactHttpsOrigin,
  type OrganizationWebOrigin,
} from "@openwork/types/den/organization-web-origins";
import { ChevronRight, CircleAlert, Lock, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { DenButton } from "../../_components/ui/button";
import { permissionLockReason } from "../../_lib/den-org";
import { DenInput } from "../../_components/ui/input";
import { DenList, DenListRow } from "../../_components/ui/list-row";
import {
  useApproveOrgWebOrigin,
  useOrgWebOrigins,
  useRemoveOrgWebOrigin,
} from "./org-web-origins-data";

const INVALID_ORIGIN_MESSAGE =
  "Enter an exact HTTPS origin like https://workspace.example.com, with an optional port and no path.";
const DUPLICATE_ORIGIN_MESSAGE = "This origin is already approved.";

function formatApprovedDate(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function approvedMeta(entry: OrganizationWebOrigin): string {
  const by = entry.createdByName?.trim() || "a workspace owner";
  const date = formatApprovedDate(entry.createdAt);
  return date ? `Approved by ${by} on ${date}` : `Approved by ${by}`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function countLabel(count: number): string {
  if (count === 0) return "None";
  return count === 1 ? "1 origin" : `${count} origins`;
}

export function OrgWebOriginsSection({ orgId, canManage, focused = false }: { orgId: string; canManage: boolean; focused?: boolean }) {
  const inputId = useId();
  const errorId = useId();
  const query = useOrgWebOrigins(orgId);
  const approve = useApproveOrgWebOrigin(orgId);
  const remove = useRemoveOrgWebOrigin(orgId);
  const [draft, setDraft] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);

  const origins = query.data?.origins ?? [];
  const limit = query.data?.limit ?? ORGANIZATION_WEB_ORIGIN_LIMIT;
  const atLimit = origins.length >= limit;
  const busy = approve.isPending || remove.isPending;

  async function approveOrigin(origin: string): Promise<boolean> {
    setActionError(null);
    try {
      await approve.mutateAsync(origin);
      return true;
    } catch (error) {
      setActionError(errorMessage(error, `Couldn't approve ${origin}. Try again.`));
      return false;
    }
  }

  async function handleApprove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || atLimit) return;
    const normalized = normalizeExactHttpsOrigin(draft);
    if (!normalized) {
      setInputError(INVALID_ORIGIN_MESSAGE);
      return;
    }
    if (origins.some((entry) => entry.origin.toLowerCase() === normalized.toLowerCase())) {
      setInputError(DUPLICATE_ORIGIN_MESSAGE);
      return;
    }
    setInputError(null);
    setRemoved(null);
    if (await approveOrigin(normalized)) setDraft("");
  }

  async function handleRemove(entry: OrganizationWebOrigin) {
    if (busy) return;
    setActionError(null);
    setInputError(null);
    setRemoved(null);
    try {
      await remove.mutateAsync(entry);
      setRemoved(entry.origin);
    } catch (error) {
      setActionError(errorMessage(error, `Couldn't remove ${entry.origin}. Try again.`));
    }
  }

  async function handleUndo() {
    if (!removed || busy) return;
    if (await approveOrigin(removed)) setRemoved(null);
  }

  const summaryState = query.isPending ? (
    <span
      aria-hidden="true"
      data-testid="web-origins-summary-skeleton"
      className="inline-block h-3 w-14 rounded bg-gray-100 motion-safe:animate-pulse"
    />
  ) : query.isError ? (
    "Unavailable"
  ) : (
    countLabel(origins.length)
  );

  return (
    <div className="border-y border-[var(--den-list-line)]" data-section="org-web-origins">
      <details className="group">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gray-900 [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-2">
            <ChevronRight
              size={16}
              strokeWidth={1.5}
              aria-hidden="true"
              className="shrink-0 text-gray-400 transition-transform duration-150 ease-out group-open:rotate-90 motion-reduce:transition-none"
            />
            <span className="text-[13px] font-medium text-[var(--dls-text-primary)]">{focused ? "Websites allowed to use OpenWork sign-in" : "Approved web origins"}</span>
          </span>
          <span className="shrink-0 text-[13px] text-gray-500" data-testid="web-origins-summary-state">
            {query.isPending ? <span className="sr-only">Loading</span> : null}
            {summaryState}
          </span>
        </summary>

        <div className="grid gap-4 border-t border-[var(--den-list-line)] py-4 text-[13px] leading-5">
          {query.isPending ? (
            <div aria-hidden="true" className="grid gap-2">
              {[0, 1].map((index) => (
                <div key={index} className="h-10 rounded-lg bg-gray-100 motion-safe:animate-pulse" />
              ))}
            </div>
          ) : query.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-red-700">
              <span className="flex items-center gap-2">
                <CircleAlert size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                Couldn&apos;t load approved origins. Try again.
              </span>
              <DenButton variant="ghost" size="xs" onClick={() => void query.refetch()}>
                Try again
              </DenButton>
            </div>
          ) : origins.length === 0 ? (
            <p className="text-gray-500">No origins approved yet.</p>
          ) : (
            <DenList className="-mx-6 !rounded-none !border-0">
              {origins.map((entry) => (
                <DenListRow
                  key={entry.id}
                  dataAttributes={{ "data-web-origin": entry.origin }}
                  title={<span className="block whitespace-normal break-all font-mono text-[13px] font-medium">{entry.origin}</span>}
                  meta={approvedMeta(entry)}
                  action={(
                    <DenButton
                      variant="ghost"
                      size="xs"
                      aria-label={`Remove ${entry.origin}`}
                      title={canManage ? "Remove" : permissionLockReason("web_origins.manage")}
                      disabled={!canManage || busy}
                      onClick={() => void handleRemove(entry)}
                    >
                      <X size={16} strokeWidth={1.5} aria-hidden="true" />
                    </DenButton>
                  )}
                />
              ))}
            </DenList>
          )}

          {removed ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 text-gray-600">
              <span className="min-w-0 truncate">Removed {removed}</span>
              <DenButton variant="ghost" size="xs" loading={approve.isPending} onClick={() => void handleUndo()}>
                Undo
              </DenButton>
            </div>
          ) : null}

          {!query.isError ? (
            <form className="grid gap-2" onSubmit={(event) => void handleApprove(event)} noValidate>
              <label htmlFor={inputId} className="sr-only">Origin to approve</label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <DenInput
                  id={inputId}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://workspace.example.com"
                  value={draft}
                  disabled={!canManage || atLimit || query.isPending}
                  aria-invalid={inputError ? true : undefined}
                  aria-describedby={inputError ? errorId : undefined}
                  className={`${COMPACT_INPUT_CLASS} font-mono`}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setInputError(null);
                  }}
                />
                <DenButton
                  type="submit"
                  variant="secondary"
                  size="sm"
                  loading={approve.isPending && !removed}
                  disabled={!canManage || atLimit || query.isPending || busy}
                  className="shrink-0"
                >
                  Approve origin
                </DenButton>
              </div>
              {inputError || actionError ? (
                <p id={errorId} role="alert" className="text-red-700">
                  {inputError ?? actionError}
                </p>
              ) : null}
              {canManage ? (
                <p className="text-gray-500">
                  {atLimit
                    ? `Remove an origin to approve another. Up to ${limit}.`
                    : "Members confirm before signing in on an approved origin. That site can then act for them in this organization only."}
                </p>
              ) : (
                <p className="flex items-center gap-2 text-gray-500">
                  <Lock size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                  {`Locked. ${permissionLockReason("web_origins.manage")}`}
                </p>
              )}
            </form>
          ) : null}
        </div>
      </details>
    </div>
  );
}
