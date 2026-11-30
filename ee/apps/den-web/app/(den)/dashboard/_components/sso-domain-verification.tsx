"use client";

import { Check, ChevronRight, Copy, KeyRound, RefreshCw, ShieldAlert } from "lucide-react";
import { DNS_PROVIDER_HOST_MAX_LENGTH } from "@openwork-ee/den-sso";
import { DenButton } from "../../_components/ui/button";
import { DenNotice } from "../../_components/ui/notice";
import {
  formatSsoDomainChallengeExpiry,
  SSO_DOMAIN_CHECK_LABELS,
  type SsoDomainChallenge,
  type SsoDomainCheck,
  type SsoDomainRecord,
  type SsoDomainVerificationFailure,
} from "../../_lib/sso-domain-verification";

export type SsoDomainVerificationProps = {
  records: SsoDomainRecord[];
  challenge: SsoDomainChallenge | null;
  failure: SsoDomainVerificationFailure | null;
  canManage: boolean;
  requesting: boolean;
  verifying: boolean;
  copiedKey: string | null;
  onCopy: (value: string, key: string) => void;
  onRequest: () => void;
  onVerify: () => void;
};

type CopyControls = Pick<SsoDomainVerificationProps, "copiedKey" | "onCopy">;

function RecordField({ label, value, placeholder, hint, copyKey, copiedKey, onCopy }: CopyControls & {
  label: string;
  value: string | null;
  placeholder?: string;
  hint?: string;
  copyKey: string;
}) {
  return (
    <div className="grid gap-1 px-5 py-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-start sm:gap-4" data-testid={`sso-domain-${copyKey}`}>
      <p className="pt-0.5 text-[13px] font-medium text-[var(--dls-text-secondary)]">{label}</p>
      <div className="min-w-0">
        {value
          ? <code className="block break-all font-mono text-[13px] leading-6 text-[var(--dls-text-primary)]">{value}</code>
          : <p className="text-[13px] leading-6 text-[var(--dls-text-secondary)]">{placeholder}</p>}
        {hint ? <p className="mt-0.5 text-[12px] leading-5 text-[var(--dls-text-secondary)]">{hint}</p> : null}
      </div>
      {value ? (
        <DenButton variant="secondary" size="sm" icon={copiedKey === copyKey ? Check : Copy} aria-label={`Copy ${label.toLowerCase()}`} onClick={() => onCopy(value, copyKey)}>
          {copiedKey === copyKey ? "Copied" : "Copy"}
        </DenButton>
      ) : null}
    </div>
  );
}

function DomainRecord({ record, grouped, copiedKey, onCopy }: CopyControls & { record: SsoDomainRecord; grouped: boolean }) {
  const [own, ...parents] = record.hosts;
  if (!own) return null;
  return (
    <div className="divide-y divide-[var(--dls-border)]" data-testid="sso-domain-record" data-domain={record.domain}>
      {grouped ? <p className="bg-[var(--dls-hover)] px-5 py-2 text-[13px] font-medium text-[var(--dls-text-primary)]">{record.domain}</p> : null}
      <RecordField
        label="Host / name"
        value={own.host}
        hint={`Enter this when your DNS provider adds ${own.zone} for you. Most do.`}
        copyKey={`host-${record.domain}`}
        copiedKey={copiedKey}
        onCopy={onCopy}
      />
      <RecordField
        label="Full DNS name"
        value={record.dnsName}
        hint="Enter this only when your DNS provider asks for the complete name."
        copyKey={`name-${record.domain}`}
        copiedKey={copiedKey}
        onCopy={onCopy}
      />
      {parents.length > 0 ? (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-5 py-3 text-[13px] font-medium text-[var(--dls-text-primary)]">
            <ChevronRight size={14} aria-hidden="true" className="transition-transform group-open:rotate-90" />
            Managing DNS for a parent domain?
          </summary>
          <div className="divide-y divide-[var(--dls-border)] border-t border-[var(--dls-border)]">
            {parents.map((parent) => (
              <RecordField
                key={parent.zone}
                label={`In ${parent.zone}`}
                value={parent.host}
                hint={parent.exceedsProviderHostLimit
                  ? `${parent.host.length} characters. Some DNS providers accept at most ${DNS_PROVIDER_HOST_MAX_LENGTH} in the Host field; if yours refuses it, manage ${record.domain} as its own zone or use a provider without that limit.`
                  : `The Host when you edit the ${parent.zone} zone.`}
                copyKey={`host-${record.domain}-${parent.zone}`}
                copiedKey={copiedKey}
                onCopy={onCopy}
              />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function CheckResult({ check }: { check: SsoDomainCheck }) {
  return (
    <li className="grid gap-1 px-5 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4" data-testid="sso-domain-check" data-status={check.status}>
      <p className={`text-[13px] font-medium ${check.status === "verified" ? "text-emerald-700" : "text-[var(--dls-text-primary)]"}`}>{SSO_DOMAIN_CHECK_LABELS[check.status]}</p>
      <p className="min-w-0 break-words text-[13px] leading-5 text-[var(--dls-text-secondary)]">{check.message}</p>
    </li>
  );
}

export function SsoDomainVerification({ records, challenge, failure, canManage, requesting, verifying, copiedKey, onCopy, onRequest, onVerify }: SsoDomainVerificationProps) {
  const domains = records.map((record) => record.domain);
  const several = records.length > 1;
  return (
    <section data-testid="sso-domain-verification" className="overflow-hidden rounded-[24px] border border-[var(--dls-border)] bg-[var(--dls-surface)] text-[14px] text-[var(--dls-text-primary)]">
      <div className="flex flex-col gap-4 border-b border-[var(--dls-border)] bg-[var(--dls-hover)] px-5 py-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 rounded-full bg-amber-900 p-2 text-amber-50"><ShieldAlert size={18} aria-hidden="true" /></span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[16px] font-semibold tracking-[-0.02em]">Verify your domain first</p>
              <span className="rounded-full border border-amber-300 bg-white/80 px-2.5 py-0.5 text-[12px] font-medium text-amber-800">Pending verification</span>
            </div>
            <p className="mt-1 max-w-2xl leading-6 text-[var(--dls-text-secondary)]">
              This connection stays off until a DNS TXT record proves your workspace controls <strong>{domains.join(", ")}</strong>.{several ? " Add one record with the same value for each domain." : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <DenButton variant="secondary" icon={KeyRound} onClick={onRequest} disabled={requesting || !canManage}>
            {requesting ? "Requesting…" : "Request token"}
          </DenButton>
          <DenButton variant="primary" icon={RefreshCw} onClick={onVerify} disabled={verifying || !canManage || !challenge}>
            {verifying ? "Checking DNS…" : "Verify domain"}
          </DenButton>
        </div>
      </div>

      {failure ? (
        <div className="border-b border-[var(--dls-border)]" data-testid="sso-domain-result" data-reason={failure.reason}>
          {failure.reason === "not_verified" && failure.domains.length > 0 ? (
            <>
              <p className="px-5 pt-4 text-[13px] font-medium text-[var(--dls-text-primary)]">
                {several ? "Not verified yet. Here is what DNS shows for each domain." : "Not verified yet. Here is what DNS shows."}
              </p>
              <ul className="divide-y divide-[var(--dls-border)]" role="status">
                {failure.domains.map((check) => <CheckResult key={check.domain} check={check} />)}
              </ul>
            </>
          ) : (
            <DenNotice tone="warning" presentation="inline" message={failure.message} className="m-3" />
          )}
        </div>
      ) : null}

      <div className="divide-y divide-[var(--dls-border)]">
        <RecordField label="Record type" value="TXT" copyKey="type" copiedKey={copiedKey} onCopy={onCopy} />
        {records.map((record) => <DomainRecord key={record.domain} record={record} grouped={several} copiedKey={copiedKey} onCopy={onCopy} />)}
        <RecordField
          label="Value"
          value={challenge?.token ?? null}
          placeholder="Request a token to see the TXT value."
          hint={challenge ? formatSsoDomainChallengeExpiry(challenge.expiresAt) : undefined}
          copyKey="value"
          copiedKey={copiedKey}
          onCopy={onCopy}
        />
      </div>

      <div className="grid gap-3 border-t border-[var(--dls-border)] px-5 py-4 text-[13px] leading-5 text-[var(--dls-text-secondary)] sm:grid-cols-2">
        <p><strong className="text-[var(--dls-text-primary)]">Host or full DNS name, never both.</strong> If your provider adds the domain and you also paste the full name, the record lands at a name ending in the domain twice and cannot be found.</p>
        <p><strong className="text-[var(--dls-text-primary)]">One-time proof.</strong> DNS changes can take a while to show. Once the domain is verified you can remove the record; changing the domain needs a new check.</p>
      </div>
    </section>
  );
}
