"use client";

import Link from "next/link";
import { notFound, useRouter } from "next/navigation";
import { useState } from "react";
import { Bot, Globe, KeyRound, Plus, ShieldCheck, Users } from "lucide-react";
import { DenBadge } from "../../../_components/ui/badge";
import { DenButton } from "../../../_components/ui/button";
import { DashboardPageTemplate } from "../../../_components/ui/dashboard-page-template";
import { DenInput } from "../../../_components/ui/input";
import { DenNotice } from "../../../_components/ui/notice";
import { DenSecretInput } from "../../../_components/ui/secret-input";
import { DenSegmented } from "../../../_components/ui/segmented";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import { DenSwitch } from "../../../_components/ui/switch";
import {
  getOrgAccessFlags,
  getSecretDetailRoute,
  getSecretsRoute,
  orgFeatureEnabled,
  type DenOrgContext,
} from "../../../_lib/den-org";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import {
  type OrgSecretSummary,
  type SecretBoundary,
  type SecretRuleDecision,
  type SecretType,
  useAllowSecretBlindUse,
  useCreateOrgSecret,
  useDeleteOrgSecret,
  useDeleteSecretRule,
  useManageableConnectorsForSecrets,
  useOrgAgentsForSecrets,
  useOrgSecretDetail,
  useOrgSecrets,
  useRevokeSecretBlindUse,
  useRotateOrgSecret,
  useSetSecretRule,
} from "./data";

const SECRET_TYPE_OPTIONS = [
  { value: "mcp_header" as const, label: "MCP header" },
  { value: "http_header" as const, label: "HTTP host header" },
  { value: "ssh_key" as const, label: "SSH key" },
  { value: "cli_env" as const, label: "CLI env" },
];

const BOUNDARY_OPTIONS = [
  { value: "cloud_only" as const, label: "Cloud & sandboxes only" },
  { value: "desktop_allowed" as const, label: "Desktop allowed" },
];

function formatTarget(secret: OrgSecretSummary): string {
  if (secret.secretType === "mcp_header") {
    return `MCP connector · ${secret.targetConnectionName ?? secret.targetConnectionId ?? ""}`;
  }
  if (secret.secretType === "http_header") {
    return `HTTPS host · ${secret.targetHost ?? ""} (${secret.headerName ?? "Authorization"})`;
  }
  if (secret.secretType === "ssh_key") {
    return `SSH host · ${secret.targetHost ?? ""}`;
  }
  return `CLI binary · ${secret.targetCommand ?? ""} ($${secret.envName ?? ""})`;
}

function formatBoundary(secret: OrgSecretSummary): string {
  if (secret.secretType === "ssh_key") {
    return secret.executionBoundary === "cloud_only"
      ? "Cloud sandboxes only"
      : "Desktop allowed (signs in Cloud)";
  }
  return secret.executionBoundary === "cloud_only" ? "Cloud & sandboxes only" : "Desktop allowed";
}

function formatBlindUse(secret: OrgSecretSummary): string {
  if (secret.blindUseSummary.everyone) return "Everyone";
  const parts: string[] = [];
  if (secret.blindUseSummary.teams > 0) {
    parts.push(`${secret.blindUseSummary.teams} ${secret.blindUseSummary.teams === 1 ? "team" : "teams"}`);
  }
  if (secret.blindUseSummary.members > 0) {
    parts.push(`${secret.blindUseSummary.members} ${secret.blindUseSummary.members === 1 ? "person" : "people"}`);
  }
  if (secret.blindUseSummary.agents > 0) {
    parts.push(`${secret.blindUseSummary.agents} ${secret.blindUseSummary.agents === 1 ? "agent" : "agents"}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Nobody yet";
}

function AddSecretComposer({
  orgId,
  orgSlug,
  onCancel,
}: {
  orgId: string;
  orgSlug: string | null;
  onCancel: () => void;
}) {
  const router = useRouter();
  const createSecret = useCreateOrgSecret(orgId);
  const connectorsQuery = useManageableConnectorsForSecrets(orgId);

  const [name, setName] = useState("");
  const [secretType, setSecretType] = useState<SecretType>("http_header");
  const [boundary, setBoundary] = useState<SecretBoundary>("cloud_only");
  const [targetConnectionId, setTargetConnectionId] = useState("");
  const [targetHost, setTargetHost] = useState("");
  const [targetCommand, setTargetCommand] = useState("");
  const [headerName, setHeaderName] = useState("Authorization");
  const [envName, setEnvName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveBoundary: SecretBoundary = secretType === "mcp_header" ? "cloud_only" : boundary;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    try {
      const created = await createSecret.mutateAsync({
        name,
        secretType,
        executionBoundary: effectiveBoundary,
        targetConnectionId: secretType === "mcp_header" ? targetConnectionId : undefined,
        targetHost: secretType === "http_header" || secretType === "ssh_key" ? targetHost : undefined,
        targetCommand: secretType === "cli_env" ? targetCommand : undefined,
        headerName: secretType === "mcp_header" || secretType === "http_header" ? headerName : undefined,
        envName: secretType === "cli_env" && envName.trim() ? envName : undefined,
        secretValue,
        defaultRule: "ask",
      });
      router.push(getSecretDetailRoute(orgSlug, created.secret.id));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not store secret.");
    }
  }

  const connectors = connectorsQuery.data?.connections ?? [];

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-testid="add-org-secret-form"
      className="space-y-5 rounded-2xl border border-[var(--den-shell-line)] bg-white p-6"
    >
      <div className="space-y-1">
        <h2 className="text-[16px] font-medium text-gray-950">Store a write-only secret</h2>
        <p className="text-[13px] text-[var(--dls-text-secondary)]">
          Type, target, and execution boundary are cryptographically locked to this secret so it cannot be redirected to another server.
        </p>
      </div>

      {errorMessage ? <DenNotice tone="error" message={errorMessage} /> : null}

      <div className="space-y-1.5">
        <label htmlFor="secret-name" className="block text-[13px] font-medium text-gray-900">
          Secret name
        </label>
        <DenInput
          id="secret-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="bastion-ssh"
          autoComplete="off"
          required
          className="font-mono text-[13px]"
        />
      </div>

      <div className="space-y-1.5">
        <span className="block text-[13px] font-medium text-gray-900">1. Secret type</span>
        <DenSegmented
          aria-label="Secret type"
          options={SECRET_TYPE_OPTIONS}
          value={secretType}
          onChange={setSecretType}
        />
      </div>

      {secretType === "mcp_header" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="secret-connector" className="block text-[13px] font-medium text-gray-900">
              2. Locked MCP connector
            </label>
            <select
              id="secret-connector"
              value={targetConnectionId}
              onChange={(e) => setTargetConnectionId(e.target.value)}
              required
              className="h-[42px] w-full rounded-lg border border-gray-200 bg-white px-3 text-[13px] text-gray-900"
            >
              <option value="">Choose a connector…</option>
              {connectors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="secret-header-name" className="block text-[13px] font-medium text-gray-900">
              Header name
            </label>
            <DenInput
              id="secret-header-name"
              value={headerName}
              onChange={(e) => setHeaderName(e.target.value)}
              placeholder="Authorization"
              className="font-mono text-[13px]"
            />
          </div>
        </div>
      ) : null}

      {secretType === "http_header" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="secret-http-host" className="block text-[13px] font-medium text-gray-900">
              2. Locked HTTPS hostname
            </label>
            <DenInput
              id="secret-http-host"
              value={targetHost}
              onChange={(e) => setTargetHost(e.target.value)}
              placeholder="api.example.com"
              required
              className="font-mono text-[13px]"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="secret-http-header" className="block text-[13px] font-medium text-gray-900">
              Header name
            </label>
            <DenInput
              id="secret-http-header"
              value={headerName}
              onChange={(e) => setHeaderName(e.target.value)}
              placeholder="Authorization"
              className="font-mono text-[13px]"
            />
          </div>
        </div>
      ) : null}

      {secretType === "ssh_key" ? (
        <div className="space-y-1.5">
          <label htmlFor="secret-ssh-host" className="block text-[13px] font-medium text-gray-900">
            2. Locked SSH hostname
          </label>
          <DenInput
            id="secret-ssh-host"
            value={targetHost}
            onChange={(e) => setTargetHost(e.target.value)}
            placeholder="bastion.example.com"
            required
            className="font-mono text-[13px]"
          />
        </div>
      ) : null}

      {secretType === "cli_env" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="secret-cli-cmd" className="block text-[13px] font-medium text-gray-900">
              2. Locked CLI binary
            </label>
            <DenInput
              id="secret-cli-cmd"
              value={targetCommand}
              onChange={(e) => setTargetCommand(e.target.value)}
              placeholder="psql"
              required
              className="font-mono text-[13px]"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="secret-cli-env" className="block text-[13px] font-medium text-gray-900">
              Environment variable
            </label>
            <DenInput
              id="secret-cli-env"
              value={envName}
              onChange={(e) => setEnvName(e.target.value)}
              placeholder="PGPASSWORD"
              className="font-mono text-[13px]"
            />
          </div>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <span className="block text-[13px] font-medium text-gray-900">3. Execution boundary</span>
        {secretType === "mcp_header" ? (
          <p className="text-[13px] text-[var(--dls-text-secondary)]">
            MCP header secrets always stay in OpenWork Cloud and never reach user laptops.
          </p>
        ) : (
          <>
            <DenSegmented
              aria-label="Execution boundary"
              options={BOUNDARY_OPTIONS}
              value={boundary}
              onChange={setBoundary}
            />
            <p className="text-[12px] text-[var(--dls-text-secondary)]">
              {secretType === "ssh_key"
                ? "SSH private keys always sign challenges inside OpenWork Cloud, so private key bytes never touch laptops even when Desktop is allowed."
                : boundary === "cloud_only"
                  ? "Secret bytes never leave OpenWork Cloud or Cloud sandboxes."
                  : "Signed-in OpenWork Desktop sessions may invoke brokered requests."}
            </p>
          </>
        )}
      </div>

      <div className="space-y-1.5">
        <label htmlFor="secret-value" className="block text-[13px] font-medium text-gray-900">
          Secret value (write-only)
        </label>
        <DenSecretInput
          id="secret-value"
          value={secretValue}
          onChange={setSecretValue}
          multiline={secretType === "ssh_key"}
          rows={secretType === "ssh_key" ? 5 : undefined}
          placeholder={secretType === "ssh_key" ? "-----BEGIN OPENSSH PRIVATE KEY-----" : "Paste secret value"}
          autoComplete="new-password"
          required
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-2">
        <DenButton variant="secondary" size="sm" onClick={onCancel}>
          Cancel
        </DenButton>
        <DenButton type="submit" size="sm" loading={createSecret.isPending}>
          Store secret
        </DenButton>
      </div>
    </form>
  );
}

export function AdminSecretsScreen() {
  const { orgContext, activeOrg } = useOrgDashboard();
  const [adding, setAdding] = useState(false);

  if (!orgContext) return <DenSkeleton className="m-8 h-48" />;
  const access = getOrgAccessFlags(
    orgContext.currentMember.role,
    orgContext.currentMember.isOwner,
    orgContext.currentMember.permissions,
  );
  if (!orgFeatureEnabled(orgContext, "orgSecrets") || !access.canViewAllConnections) {
    notFound();
  }

  return <SecretsListContent org={orgContext} orgSlug={activeOrg?.slug ?? null} canManage={access.canManageConnections} adding={adding} setAdding={setAdding} />;
}

function SecretsListContent({
  org,
  orgSlug,
  canManage,
  adding,
  setAdding,
}: {
  org: DenOrgContext;
  orgSlug: string | null;
  canManage: boolean;
  adding: boolean;
  setAdding: (next: boolean) => void;
}) {
  const secretsQuery = useOrgSecrets(org.organization.id);
  const items = secretsQuery.data?.secrets ?? [];

  return (
    <div data-org-secrets-screen="">
      <DashboardPageTemplate
        title="Secrets"
        description="Write-only secrets locked to a type, target, and execution boundary. People and agents can run with them, never view or download them."
        action={
          canManage && !adding ? (
            <DenButton size="sm" icon={Plus} onClick={() => setAdding(true)} data-testid="add-org-secret-button">
              Add secret
            </DenButton>
          ) : null
        }
      >
        <div className="space-y-6">
          {adding ? (
            <AddSecretComposer orgId={org.organization.id} orgSlug={orgSlug} onCancel={() => setAdding(false)} />
          ) : null}

          {secretsQuery.isError ? (
            <DenNotice tone="error" message="Could not load organization secrets." />
          ) : null}

          {secretsQuery.isPending ? <DenSkeleton className="h-36 w-full" /> : null}

          {!secretsQuery.isPending && items.length === 0 && !adding ? (
            <div className="rounded-2xl border border-[var(--den-shell-line)] bg-white px-6 py-10 text-center">
              <KeyRound className="mx-auto h-6 w-6 text-gray-400" />
              <p className="mt-2 text-[14px] font-medium text-gray-900">No secrets stored yet</p>
              <p className="mt-1 text-[13px] text-[var(--dls-text-secondary)]">
                Store an MCP header, HTTP token, SSH private key, or CLI secret so teams and agents can use it blindly.
              </p>
            </div>
          ) : null}

          {items.length > 0 ? (
            <div className="divide-y divide-[var(--den-list-line)] rounded-2xl border border-[var(--den-shell-line)] bg-white">
              {items.map((secret) => (
                <Link
                  key={secret.id}
                  href={getSecretDetailRoute(orgSlug, secret.id)}
                  data-testid={`org-secret-row-${secret.name}`}
                  className="flex items-center gap-4 px-5 py-3.5 transition hover:bg-[var(--dls-hover)]"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-[14px] font-medium text-gray-900">{secret.name}</span>
                      <DenBadge size="sm" tone="neutral">
                        {formatBoundary(secret)}
                      </DenBadge>
                    </div>
                    <p className="truncate text-[12.5px] text-[var(--dls-text-secondary)]">{formatTarget(secret)}</p>
                  </div>
                  <div className="hidden w-44 text-right text-[12.5px] text-[var(--dls-text-secondary)] md:block">
                    {formatBlindUse(secret)}
                  </div>
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </DashboardPageTemplate>
    </div>
  );
}

export function AdminSecretDetailScreen({ secretId }: { secretId: string }) {
  const { orgContext, activeOrg } = useOrgDashboard();
  if (!orgContext) return <DenSkeleton className="m-8 h-48" />;
  const access = getOrgAccessFlags(
    orgContext.currentMember.role,
    orgContext.currentMember.isOwner,
    orgContext.currentMember.permissions,
  );
  if (!orgFeatureEnabled(orgContext, "orgSecrets") || !access.canViewAllConnections) {
    notFound();
  }
  return (
    <SecretDetailContent
      org={orgContext}
      orgSlug={activeOrg?.slug ?? null}
      secretId={secretId}
      canManage={access.canManageConnections}
    />
  );
}

const RULE_OPTIONS = [
  { value: "default" as const, label: "Default (Ask)" },
  { value: "allow" as const, label: "Allow" },
  { value: "ask" as const, label: "Ask" },
  { value: "block" as const, label: "Block" },
];

function SecretDetailContent({
  org,
  orgSlug,
  secretId,
  canManage,
}: {
  org: DenOrgContext;
  orgSlug: string | null;
  secretId: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const orgId = org.organization.id;
  const detailQuery = useOrgSecretDetail(orgId, secretId);
  const agentsQuery = useOrgAgentsForSecrets(orgId, orgFeatureEnabled(org, "personalAgents") && canManage);
  const rotateSecret = useRotateOrgSecret(orgId, secretId);
  const deleteSecret = useDeleteOrgSecret(orgId);
  const allowBlindUse = useAllowSecretBlindUse(orgId, secretId);
  const revokeBlindUse = useRevokeSecretBlindUse(orgId, secretId);
  const setRule = useSetSecretRule(orgId, secretId);
  const clearRule = useDeleteSecretRule(orgId, secretId);

  const [replacementValue, setReplacementValue] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [ruleAudience, setRuleAudience] = useState("organization:everyone");
  const [actionError, setActionError] = useState<string | null>(null);

  if (detailQuery.isPending) return <DenSkeleton className="m-8 h-64" />;
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="mx-auto max-w-[760px] p-8">
        <DenNotice tone="error" message="Secret not found in this organization." />
      </div>
    );
  }

  const { secret, blindUse, rules } = detailQuery.data;
  const orgBlockRule = rules.find((r) => r.subjectKind === "organization" && r.rule === "block");
  const [audKind, audId] = ruleAudience.split(":");
  const subjectKind =
    audKind === "team" || audKind === "member" || audKind === "agent" ? audKind : ("organization" as const);
  const subjectId = audId || "everyone";
  const currentSubjectRule =
    rules.find((r) => r.subjectKind === subjectKind && r.subjectId === subjectId)?.rule ?? "default";

  async function handleReplace(e: React.FormEvent) {
    e.preventDefault();
    setActionError(null);
    try {
      await rotateSecret.mutateAsync(replacementValue);
      setReplacementValue("");
      setReplacing(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not replace secret value.");
    }
  }

  async function handleRuleChange(choice: "default" | SecretRuleDecision) {
    setActionError(null);
    try {
      if (choice === "default") {
        await clearRule.mutateAsync({ subjectKind, subjectId });
      } else {
        await setRule.mutateAsync({ subjectKind, subjectId, rule: choice });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update rule.");
    }
  }

  async function handleDelete() {
    setActionError(null);
    try {
      await deleteSecret.mutateAsync(secret.id);
      router.push(getSecretsRoute(orgSlug));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove secret.");
    }
  }

  const heldTeamIds = new Set(blindUse.teams.map((t) => t.teamId));
  const heldMemberIds = new Set(blindUse.principals.map((p) => p.memberId));
  const availableTeams = org.teams.filter((t) => !heldTeamIds.has(t.id));
  const availableMembers = org.members.filter((m) => !heldMemberIds.has(m.id));
  const heldAgentIds = new Set(blindUse.principals.flatMap((p) => (p.agentId ? [p.agentId] : [])));
  const availableAgents = (agentsQuery.data?.items ?? []).filter((a) => !heldAgentIds.has(a.id));

  return (
    <div className="mx-auto w-full max-w-[760px] space-y-8 px-6 py-8">
      <div className="space-y-3">
        <Link href={getSecretsRoute(orgSlug)} className="text-[13px] text-[var(--dls-text-secondary)] hover:text-gray-900">
          ← Secrets
        </Link>
        <div className="flex items-center gap-3.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-mono text-[24px] font-medium tracking-[-0.4px] text-gray-950">{secret.name}</h1>
            <p className="text-[13px] text-[var(--dls-text-secondary)]">
              {formatTarget(secret)} · {formatBoundary(secret)} · Version {secret.secretVersion}
            </p>
          </div>
        </div>
      </div>

      {actionError ? <DenNotice tone="error" message={actionError} /> : null}

      <section className="space-y-4 rounded-2xl border border-[var(--den-shell-line)] bg-white p-5">
        <div className="space-y-1">
          <h2 className="text-[14px] font-medium text-gray-900">Secret value (write-only)</h2>
          <p className="text-[12.5px] text-[var(--dls-text-secondary)]">
            Stored encrypted with hardware/envelope AAD binding its type, target, and boundary. Saved values can never be read back.
          </p>
        </div>

        <form onSubmit={(e) => void handleReplace(e)} className="space-y-3">
          <DenSecretInput
            value={replacementValue}
            onChange={setReplacementValue}
            saved
            replacing={replacing}
            onReplacingChange={setReplacing}
            multiline={secret.secretType === "ssh_key"}
            rows={secret.secretType === "ssh_key" ? 5 : undefined}
            disabled={!canManage}
            placeholder="Enter replacement value"
            replaceTestId="secret-replace-value"
          />
          {replacing && replacementValue.trim().length >= 4 ? (
            <div className="flex justify-end">
              <DenButton type="submit" size="sm" loading={rotateSecret.isPending}>
                Save replacement
              </DenButton>
            </div>
          ) : null}
        </form>

        {secret.sshPublicKey ? (
          <div className="space-y-1.5 border-t border-[var(--den-list-line)] pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-gray-700">Derived SSH public key (safe to add to authorized_keys)</span>
              {secret.sshFingerprint ? (
                <span className="font-mono text-[11.5px] text-[var(--dls-text-secondary)]">{secret.sshFingerprint}</span>
              ) : null}
            </div>
            <pre className="overflow-x-auto rounded-lg bg-gray-50 p-3 font-mono text-[12px] text-gray-800">
              {secret.sshPublicKey}
            </pre>
          </div>
        ) : null}
      </section>

      <section className="space-y-3" data-testid="secret-allow-blind-use">
        <div>
          <h2 className="text-[16px] font-medium text-gray-950">Allow blind use</h2>
          <p className="text-[13px] text-[var(--dls-text-secondary)]">
            People, teams, and agents listed here can never view, copy, or download this secret. OpenWork only uses it against the locked target above.
          </p>
        </div>

        <div className="divide-y divide-[var(--den-list-line)] border-y border-[var(--den-list-line)]">
          <div className="flex items-center gap-3.5 py-3.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--dls-hover)] text-gray-600">
              <Globe className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium text-gray-900">Everyone in the organization</p>
              <p className="text-[12.5px] text-[var(--dls-text-secondary)]">
                {blindUse.everyone
                  ? "On. Everyone in the organization may run with this secret."
                  : "Off. Only the teams, people, and agents below may run with it."}
              </p>
            </div>
            <DenSwitch
              aria-label="Allow blind use for everyone in the organization"
              checked={blindUse.everyone}
              disabled={!canManage}
              onChange={(next) =>
                void (next
                  ? allowBlindUse.mutateAsync({ everyone: true })
                  : revokeBlindUse.mutateAsync({ everyone: true }))
              }
            />
          </div>

          {!blindUse.everyone ? (
            <>
              {blindUse.teams.map((team) => (
                <div key={team.teamId} className="flex items-center gap-3.5 py-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--dls-hover)] text-gray-600">
                    <Users className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium text-gray-900">{team.name}</p>
                    <p className="text-[12px] text-[var(--dls-text-secondary)]">
                      {team.members} {team.members === 1 ? "person" : "people"}, and anyone who joins later
                    </p>
                  </div>
                  {canManage ? (
                    <DenButton
                      variant="ghost"
                      size="xs"
                      onClick={() => void revokeBlindUse.mutateAsync({ teamIds: [team.teamId] })}
                    >
                      Remove
                    </DenButton>
                  ) : null}
                </div>
              ))}

              {blindUse.principals.map((principal) => (
                <div key={principal.memberId} className="flex items-center gap-3.5 py-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--dls-hover)] text-gray-600">
                    {principal.kind === "agent" ? <Bot className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium text-gray-900">
                      {principal.name ?? principal.email ?? principal.memberId}
                    </p>
                    <p className="text-[12px] text-[var(--dls-text-secondary)]">
                      {principal.kind === "agent" ? "Agent · checks Acting Person ∩ Agent" : principal.email}
                    </p>
                  </div>
                  {canManage ? (
                    <DenButton
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        void revokeBlindUse.mutateAsync(
                          principal.kind === "agent" && principal.agentId
                            ? { agentIds: [principal.agentId] }
                            : { memberIds: [principal.memberId] },
                        )
                      }
                    >
                      Remove
                    </DenButton>
                  ) : null}
                </div>
              ))}

              {canManage ? (
                <div className="flex flex-wrap items-center gap-2 py-3.5">
                  {availableTeams.length > 0 ? (
                    <select
                      aria-label="Allow blind use for team"
                      value={selectedTeamId}
                      onChange={(e) => {
                        const id = e.target.value;
                        setSelectedTeamId("");
                        if (id) void allowBlindUse.mutateAsync({ teamIds: [id] });
                      }}
                      className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-[12.5px] text-gray-700"
                    >
                      <option value="">+ Allow team…</option>
                      {availableTeams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {availableMembers.length > 0 ? (
                    <select
                      aria-label="Allow blind use for person"
                      value={selectedMemberId}
                      onChange={(e) => {
                        const id = e.target.value;
                        setSelectedMemberId("");
                        if (id) void allowBlindUse.mutateAsync({ memberIds: [id] });
                      }}
                      className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-[12.5px] text-gray-700"
                    >
                      <option value="">+ Allow person…</option>
                      {availableMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.user.name || m.user.email}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  {availableAgents.length > 0 ? (
                    <select
                      aria-label="Allow blind use for agent"
                      value={selectedAgentId}
                      onChange={(e) => {
                        const id = e.target.value;
                        setSelectedAgentId("");
                        if (id) void allowBlindUse.mutateAsync({ agentIds: [id] });
                      }}
                      className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-[12.5px] text-gray-700"
                    >
                      <option value="">+ Allow agent…</option>
                      {availableAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-[16px] font-medium text-gray-950">Approval rules</h2>
          <p className="text-[13px] text-[var(--dls-text-secondary)]">
            A block always wins. Then Ask (Once / Always / No), then Allow.
          </p>
        </div>

        <div className="space-y-4 rounded-2xl border border-[var(--den-shell-line)] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <label htmlFor="secret-rule-audience" className="text-[13px] text-[var(--dls-text-secondary)]">
                For
              </label>
              <select
                id="secret-rule-audience"
                value={ruleAudience}
                onChange={(e) => setRuleAudience(e.target.value)}
                className="h-8 rounded-lg border border-gray-200 bg-white px-3 text-[13px] font-medium text-gray-900"
              >
                <option value="organization:everyone">Everyone in {org.organization.name}</option>
                {org.teams.length > 0 ? (
                  <optgroup label="Teams">
                    {org.teams.map((t) => (
                      <option key={t.id} value={`team:${t.id}`}>
                        {t.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {org.members.length > 0 ? (
                  <optgroup label="People">
                    {org.members.map((m) => (
                      <option key={m.id} value={`member:${m.id}`}>
                        {m.user.name || m.user.email}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="text-[13px] font-medium text-gray-900">Block this whole secret</span>
              <DenSwitch
                size="sm"
                aria-label="Block this whole secret"
                checked={Boolean(orgBlockRule)}
                disabled={!canManage}
                onChange={(blocked) =>
                  void (blocked
                    ? setRule.mutateAsync({ subjectKind: "organization", subjectId: "everyone", rule: "block" })
                    : clearRule.mutateAsync({ subjectKind: "organization", subjectId: "everyone" }))
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--den-list-line)] pt-4">
            <div>
              <p className="text-[13.5px] font-medium text-gray-900">When used on locked target</p>
              <p className="text-[12px] text-[var(--dls-text-secondary)]">
                Applies across Desktop, Workbot in Slack, Automations, and agents.
              </p>
            </div>
            <DenSegmented
              aria-label="Secret approval rule"
              options={RULE_OPTIONS}
              value={currentSubjectRule}
              onChange={(choice) => void handleRuleChange(choice)}
            />
          </div>
        </div>
      </section>

      {canManage ? (
        <div className="flex justify-end border-t border-[var(--den-list-line)] pt-4">
          <DenButton variant="destructive" size="sm" loading={deleteSecret.isPending} onClick={() => void handleDelete()}>
            Remove secret
          </DenButton>
        </div>
      ) : null}
    </div>
  );
}
