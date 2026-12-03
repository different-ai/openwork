"use client";

import type { ToolPermissionAccess, ToolPermissionSubject } from "@openwork/types/den/tool-permissions";
import { notFound, useRouter } from "next/navigation";
import { useState } from "react";
import { Bot, KeyRound, Plus } from "lucide-react";
import { DenBadge } from "../../../_components/ui/badge";
import { DenButton } from "../../../_components/ui/button";
import { DashboardPageTemplate } from "../../../_components/ui/dashboard-page-template";
import { DenInput } from "../../../_components/ui/input";
import { DenNotice } from "../../../_components/ui/notice";
import { DenSecretInput } from "../../../_components/ui/secret-input";
import { DenSegmented } from "../../../_components/ui/segmented";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import {
  getOrgAccessFlags,
  getSecretDetailRoute,
  getSecretsRoute,
  orgFeatureEnabled,
  type DenOrgContext,
} from "../../../_lib/den-org";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { AccessRow, AddPicker, Avatar, IconTile, RemoveButton } from "../access-rows";
import { type AccessDraft, EMPTY_ACCESS } from "../access-summary";
import { ItemHeader, ItemPage, SectionTitle } from "../item-header";
import { DetailRows, ItemMenu, ItemPanel, ItemRow, ItemRowsSkeleton, removeEntry } from "../item-list";
import { AccessChoiceGroup } from "../tool-permissions/access-choice";
import { AudiencePicker, everyone } from "../tool-permissions/audience-picker";
import { accessLabels, toolRowAccess } from "../tool-permissions/model";
import { WhoCanUseIt } from "../who-can-use-it";
import {
  type BlindUsePatch,
  type OrgSecretDetail,
  type OrgSecretSummary,
  type SecretActivityEntry,
  useAllowSecretBlindUse,
  useCreateOrgSecret,
  useDeleteOrgSecret,
  useDeleteSecretRule,
  useOrgAgentsForSecrets,
  useOrgSecretActivity,
  useOrgSecretDetail,
  useOrgSecrets,
  useRevokeSecretBlindUse,
  useRotateOrgSecret,
  useSetSecretRule,
} from "./data";

type AddableKind = "api_key" | "web_login";
type KeyDelivery = "request" | "program";
type ApprovalChoice = "member" | "ask" | "allow";

const KIND_OPTIONS = [
  { value: "api_key" as const, label: "An API key" },
  { value: "web_login" as const, label: "A website login" },
];

const DELIVERY_OPTIONS = [
  { value: "request" as const, label: "In requests to a service" },
  { value: "program" as const, label: "By a program on their computer" },
];

const APPROVAL_OPTIONS = [
  { value: "member" as const, label: "Each person decides" },
  { value: "ask" as const, label: "Ask every time" },
  { value: "allow" as const, label: "Never ask" },
];

const APPROVAL_HELP: Record<ApprovalChoice, string> = {
  member: "Each person is asked the first time and can choose Always for themselves.",
  ask: "Each person is asked every time. Nobody can choose Always.",
  allow: "Nobody is asked. The secret is used as soon as an allowed person sends a request, runs the program or opens the site.",
};

const KIND_LABELS: Record<OrgSecretSummary["secretType"], string> = {
  http_header: "API key, added to requests",
  cli_env: "API key, given to a program",
  web_login: "Website login",
  mcp_header: "Connector header",
  ssh_key: "SSH key",
};

const RETIRED_KIND = "SSH key and connector header secrets are no longer supported. Remove this one and store an API key or a website login instead.";

function isRetired(secret: OrgSecretSummary): boolean {
  return secret.secretType === "mcp_header" || secret.secretType === "ssh_key";
}

const OUTCOME_LABELS: Record<SecretActivityEntry["outcome"], string> = {
  released: "Used",
  approval_required: "Needed approval",
  blocked: "Blocked by a rule",
  not_allowed: "Not allowed",
  wrong_target: "Wrong destination",
  wrong_boundary: "Cloud only",
  failed: "Failed",
};

const SURFACE_LABELS: Record<SecretActivityEntry["surface"], string> = {
  cli: "OpenWork CLI",
  desktop: "OpenWork desktop",
  cloud: "OpenWork Cloud",
};

const SECRET_RULE = "secret";
const ASKS_WITH_NO_RULE = { label: "Ask (no rule)", notice: "Asks. Each person can choose Always for themselves (no rule)." };
const muted = "text-[13px] text-[var(--dls-text-secondary)]";
const fieldLabel = "block text-[13px] font-medium text-[var(--dls-text-primary)]";
const fieldHelp = "text-[12px] text-[var(--dls-text-secondary)]";

function formatWhen(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function formatTarget(secret: OrgSecretSummary): string {
  if (secret.secretType === "http_header") return `Requests to ${secret.targetHost ?? ""}`;
  if (secret.secretType === "web_login") return `Signing in to ${secret.targetHost ?? ""} as ${secret.loginUsername ?? ""}`;
  if (secret.secretType === "cli_env") return `The command ${secret.targetCommand ?? ""} ($${secret.envName ?? ""})`;
  return "No longer supported";
}

function formatBoundary(secret: OrgSecretSummary): string {
  if (secret.secretType === "http_header") return "Never leaves OpenWork Cloud";
  return secret.executionBoundary === "cloud_only" ? "OpenWork Cloud only" : "On people's computers";
}

function formatAccess(secret: OrgSecretSummary): string {
  if (secret.blindUseSummary.everyone) return "Everyone";
  const { teams, members, agents } = secret.blindUseSummary;
  const parts = [
    ...(teams > 0 ? [`${teams} ${teams === 1 ? "team" : "teams"}`] : []),
    ...(members > 0 ? [`${members} ${members === 1 ? "person" : "people"}`] : []),
    ...(agents > 0 ? [`${agents} ${agents === 1 ? "agent" : "agents"}`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "Nobody yet";
}

function accessDraft(detail: OrgSecretDetail): AccessDraft {
  return {
    orgWide: detail.blindUse.everyone,
    memberIds: detail.blindUse.principals.filter((principal) => principal.kind === "member").map((principal) => principal.memberId),
    teamIds: detail.blindUse.teams.map((team) => team.teamId),
  };
}

function accessChange(from: AccessDraft, to: AccessDraft): BlindUsePatch | null {
  const teamIds = to.teamIds.filter((id) => !from.teamIds.includes(id));
  const memberIds = to.memberIds.filter((id) => !from.memberIds.includes(id));
  const everyone = to.orgWide && !from.orgWide;
  if (!everyone && teamIds.length === 0 && memberIds.length === 0) return null;
  return { ...(everyone ? { everyone: true } : {}), ...(teamIds.length ? { teamIds } : {}), ...(memberIds.length ? { memberIds } : {}) };
}

function nobodyYet(draft: AccessDraft): string {
  return draft.memberIds.length === 0 && draft.teamIds.length === 0
    ? "Off. Nobody has it yet."
    : "Off. Only the people and teams below have it.";
}

function AddSecretComposer({
  org,
  orgSlug,
  canShareWithEveryone,
  onCancel,
}: {
  org: DenOrgContext;
  orgSlug: string | null;
  canShareWithEveryone: boolean;
  onCancel: () => void;
}) {
  const router = useRouter();
  const createSecret = useCreateOrgSecret(org.organization.id);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<AddableKind>("api_key");
  const [delivery, setDelivery] = useState<KeyDelivery>("request");
  const [headerName, setHeaderName] = useState("");
  const [targetCommand, setTargetCommand] = useState("");
  const [envName, setEnvName] = useState("");
  const [targetHost, setTargetHost] = useState("");
  const [loginUsername, setLoginUsername] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [access, setAccess] = useState<AccessDraft>(EMPTY_ACCESS);
  const [approval, setApproval] = useState<ApprovalChoice>("member");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const form = kind === "web_login" ? "login" : delivery;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    try {
      const created = await createSecret.mutateAsync({
        name,
        secretType: form === "request" ? "http_header" : form === "program" ? "cli_env" : "web_login",
        executionBoundary: form === "request" ? "cloud_only" : "desktop_allowed",
        targetCommand: form === "program" ? targetCommand : undefined,
        envName: form === "program" && envName.trim() ? envName : undefined,
        targetHost: form === "program" ? undefined : targetHost,
        headerName: form === "request" && headerName.trim() ? headerName : undefined,
        loginUsername: form === "login" ? loginUsername : undefined,
        secretValue,
        allowBlindUse: accessChange(EMPTY_ACCESS, access) ?? undefined,
        defaultRule: approval === "member" ? undefined : approval,
      });
      router.push(getSecretDetailRoute(orgSlug, created.secret.id));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not store secret.");
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} data-testid="add-org-secret-form" className="flex flex-col gap-6">
      <h2 className="text-base font-semibold text-[var(--dls-text-primary)]">Add a secret</h2>

      {errorMessage ? <DenNotice tone="error" message={errorMessage} /> : null}

      <div className="flex flex-col gap-1.5">
        <span className={fieldLabel}>What is it for?</span>
        <DenSegmented
          aria-label="What the secret is for"
          className="w-fit"
          options={KIND_OPTIONS}
          value={kind}
          onChange={setKind}
          optionTestId={(value) => `secret-kind-${value}`}
        />
        <p className={fieldHelp}>
          {kind === "api_key"
            ? "A key or token for one service, such as a billing or deployment API."
            : "A username and password for one website, such as a shared LinkedIn account."}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="secret-name" className={fieldLabel}>Name</label>
        <DenInput
          id="secret-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={kind === "api_key" ? "billing-api" : "linkedin"}
          autoComplete="off"
          required
          className="font-mono text-[13px]"
        />
        <p className={fieldHelp}>Lowercase letters, digits and hyphens. People and agents refer to the secret by this name.</p>
      </div>

      {kind === "api_key" ? (
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>How is it used?</span>
          <DenSegmented
            aria-label="How the API key is used"
            className="w-fit"
            options={DELIVERY_OPTIONS}
            value={delivery}
            onChange={setDelivery}
            optionTestId={(value) => `secret-delivery-${value}`}
          />
          <p className={fieldHelp}>
            {delivery === "request"
              ? "OpenWork adds the key to requests for one service. The key never reaches a person, an agent or a computer."
              : "OpenWork gives the key to one program on the person's computer. That person could extract it."}
          </p>
        </div>
      ) : null}

      {form === "request" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-api-host" className={fieldLabel}>Service</label>
            <DenInput id="secret-api-host" value={targetHost} onChange={(event) => setTargetHost(event.target.value)} placeholder="api.example.com" required className="font-mono text-[13px]" />
            <p className={fieldHelp}>The exact host. The key is never sent anywhere else.</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-api-header" className={fieldLabel}>Header</label>
            <DenInput id="secret-api-header" value={headerName} onChange={(event) => setHeaderName(event.target.value)} placeholder="Authorization" autoComplete="off" className="font-mono text-[13px]" />
            <p className={fieldHelp}>Empty sends Authorization: Bearer and the key. Another name, such as X-API-Key, sends the key alone.</p>
          </div>
        </div>
      ) : null}

      {form === "program" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-cli-cmd" className={fieldLabel}>Program</label>
            <DenInput id="secret-cli-cmd" value={targetCommand} onChange={(event) => setTargetCommand(event.target.value)} placeholder="psql" required className="font-mono text-[13px]" />
            <p className={fieldHelp}>Only this program is ever given the key.</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-cli-env" className={fieldLabel}>Environment variable</label>
            <DenInput id="secret-cli-env" value={envName} onChange={(event) => setEnvName(event.target.value)} placeholder="PGPASSWORD" required className="font-mono text-[13px]" />
            <p className={fieldHelp}>The name the program reads it from.</p>
          </div>
        </div>
      ) : null}

      {form === "login" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-login-host" className={fieldLabel}>Website</label>
            <DenInput id="secret-login-host" value={targetHost} onChange={(event) => setTargetHost(event.target.value)} placeholder="www.linkedin.com" required className="font-mono text-[13px]" />
            <p className={fieldHelp}>The exact host of the sign-in page. The login is never filled anywhere else.</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="secret-login-username" className={fieldLabel}>Username or email</label>
            <DenInput id="secret-login-username" value={loginUsername} onChange={(event) => setLoginUsername(event.target.value)} placeholder="marketing@example.com" autoComplete="off" required className="text-[13px]" />
            <p className={fieldHelp}>Shown to admins and to the people allowed to use it.</p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="secret-value" className={fieldLabel}>{kind === "api_key" ? "Key" : "Password"}</label>
        <DenSecretInput
          id="secret-value"
          value={secretValue}
          onChange={setSecretValue}
          placeholder={kind === "api_key" ? "Paste the key" : "Paste the password"}
          autoComplete="new-password"
          required
        />
      </div>

      <section className="flex flex-col gap-2.5">
        <SectionTitle title="Who can use it" />
        <WhoCanUseIt
          value={access}
          onChange={setAccess}
          members={org.members}
          teams={org.teams}
          owner={null}
          canShareWithEveryone={canShareWithEveryone}
          everyoneOffDescription={nobodyYet(access)}
          disabled={createSecret.isPending}
        />
      </section>

      <div className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Before it is used</span>
        <DenSegmented aria-label="Approval before the secret is used" className="w-fit" options={APPROVAL_OPTIONS} value={approval} onChange={setApproval} />
        <p className={fieldHelp}>{APPROVAL_HELP[approval]}</p>
      </div>

      {form === "request" ? (
        <DenNotice
          tone="info"
          message="This key never leaves OpenWork. A person sends a request with `openwork secrets request`; OpenWork adds the key and removes it from the answer."
        />
      ) : null}
      {form === "program" ? (
        <DenNotice
          tone="warning"
          message="This key is sent to the computer of each person you allow when they run the program with `openwork secrets run`. It is hidden in what the program prints, but that person could extract it."
        />
      ) : null}
      {form === "login" ? (
        <DenNotice
          tone="warning"
          message="You can store and share this login now. Filling it into the website from the OpenWork desktop browser is not released yet, so nobody can sign in with it today."
        />
      ) : null}

      <div className="flex items-center justify-end gap-2">
        <DenButton variant="secondary" size="sm" onClick={onCancel}>Cancel</DenButton>
        <DenButton type="submit" size="sm" loading={createSecret.isPending}>Store secret</DenButton>
      </div>
    </form>
  );
}

export function AdminSecretsScreen() {
  const { orgContext, activeOrg } = useOrgDashboard();
  const [adding, setAdding] = useState(false);

  if (!orgContext) return <DenSkeleton className="m-8 h-48" />;
  const access = getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions);
  if (!orgFeatureEnabled(orgContext, "orgSecrets") || !access.canViewAllConnections) notFound();

  return (
    <SecretsListContent
      org={orgContext}
      orgSlug={activeOrg?.slug ?? null}
      canManage={access.canManageConnections}
      canShareWithEveryone={access.canShareWithEveryone}
      adding={adding}
      setAdding={setAdding}
    />
  );
}

function SecretsListContent({
  org,
  orgSlug,
  canManage,
  canShareWithEveryone,
  adding,
  setAdding,
}: {
  org: DenOrgContext;
  orgSlug: string | null;
  canManage: boolean;
  canShareWithEveryone: boolean;
  adding: boolean;
  setAdding: (next: boolean) => void;
}) {
  const secretsQuery = useOrgSecrets(org.organization.id);
  const items = secretsQuery.data?.secrets ?? [];

  return (
    <div data-org-secrets-screen="">
      <DashboardPageTemplate
        title="Secrets"
        description="API keys and logins your people and their agents can use without seeing them. Each one works only for the service or website you choose."
        action={
          canManage && !adding ? (
            <DenButton size="sm" icon={Plus} onClick={() => setAdding(true)} data-testid="add-org-secret-button">Add secret</DenButton>
          ) : null
        }
      >
        <div className="flex flex-col gap-6">
          {adding ? (
            <AddSecretComposer org={org} orgSlug={orgSlug} canShareWithEveryone={canShareWithEveryone} onCancel={() => setAdding(false)} />
          ) : null}

          {secretsQuery.isError ? <DenNotice tone="error" message="Could not load organization secrets." /> : null}
          {secretsQuery.isPending ? <ItemRowsSkeleton label="Loading secrets" /> : null}

          {!secretsQuery.isPending && items.length === 0 && !adding ? (
            <div className="flex flex-col items-center gap-1 py-10 text-center">
              <IconTile icon={KeyRound} />
              <p className="mt-1 text-[13px] font-medium text-[var(--dls-text-primary)]">No secrets stored yet</p>
              <p className={muted}>Store an API key or a website login and choose who can use it. Nobody can read it back.</p>
            </div>
          ) : null}

          {items.length > 0 && !adding ? (
            <ItemPanel>
              {items.map((secret) => (
                <ItemRow
                  key={secret.id}
                  href={getSecretDetailRoute(orgSlug, secret.id)}
                  testId={`org-secret-row-${secret.name}`}
                  logo={<IconTile icon={KeyRound} />}
                  title={secret.name}
                  description={`${formatTarget(secret)}. ${secret.lastUsedAt ? `Last used ${formatWhen(secret.lastUsedAt)}` : "Never used"}`}
                  status={formatAccess(secret)}
                />
              ))}
            </ItemPanel>
          ) : null}
        </div>
      </DashboardPageTemplate>
    </div>
  );
}

export function AdminSecretDetailScreen({ secretId }: { secretId: string }) {
  const { orgContext, activeOrg } = useOrgDashboard();
  if (!orgContext) return <DenSkeleton className="m-8 h-48" />;
  const access = getOrgAccessFlags(orgContext.currentMember.role, orgContext.currentMember.isOwner, orgContext.currentMember.permissions);
  if (!orgFeatureEnabled(orgContext, "orgSecrets") || !access.canViewAllConnections) notFound();
  return (
    <SecretDetailContent
      org={orgContext}
      orgSlug={activeOrg?.slug ?? null}
      secretId={secretId}
      canManage={access.canManageConnections}
      canShareWithEveryone={access.canShareWithEveryone}
    />
  );
}

function SecretRules({ org, detail, canManage, onError }: {
  org: DenOrgContext;
  detail: OrgSecretDetail;
  canManage: boolean;
  onError: (message: string | null) => void;
}) {
  const orgId = org.organization.id;
  const setRule = useSetSecretRule(orgId, detail.secret.id);
  const clearRule = useDeleteSecretRule(orgId, detail.secret.id);
  const [subject, setSubject] = useState<ToolPermissionSubject>(everyone);
  const busy = setRule.isPending || clearRule.isPending;
  const everyoneSelected = subject.kind === "organization";

  function rulesOf(kind: "organization" | "team" | "member", id?: string) {
    const found = detail.rules.find((rule) => rule.subjectKind === kind && (kind === "organization" || rule.subjectId === id));
    return new Map<string, ToolPermissionAccess>(found ? [[SECRET_RULE, found.rule]] : []);
  }

  const orgRules = rulesOf("organization");
  const ownRules = subject.kind === "organization" ? orgRules : rulesOf(subject.kind, subject.id);
  const memberTeams = subject.kind === "member"
    ? org.teams.filter((team) => team.memberIds.includes(subject.id)).map((team) => ({ name: team.name, rules: rulesOf("team", team.id) }))
    : [];
  const access = toolRowAccess({ toolName: SECRET_RULE, ownRules, orgRules, memberTeams, everyoneSelected, noRule: ASKS_WITH_NO_RULE });
  const subjectId = subject.kind === "organization" ? "everyone" : subject.id;

  function subjectName(kind: string, id: string): string {
    if (kind === "organization") return `Everyone in ${org.organization.name}`;
    if (kind === "team") return org.teams.find((team) => team.id === id)?.name ?? "A removed team";
    if (kind === "member") {
      const member = org.members.find((entry) => entry.id === id);
      return member ? member.user.name || member.user.email : "A removed person";
    }
    const agent = detail.blindUse.principals.find((principal) => principal.agentId === id);
    return agent?.name ? `Agent ${agent.name}` : "An agent";
  }

  async function save(rule: ToolPermissionAccess | null) {
    onError(null);
    try {
      if (rule === null) await clearRule.mutateAsync({ subjectKind: subject.kind, subjectId });
      else await setRule.mutateAsync({ subjectKind: subject.kind, subjectId, rule });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save this rule. Try again.");
    }
  }

  return (
    <section className="flex flex-col gap-2.5" data-testid="secret-rules">
      <SectionTitle title="Before it is used" />
      <p className={muted}>A block always wins. Then Ask, then Allow. With no rule, each person is asked and can choose Always for themselves.</p>
      <AudiencePicker org={org} subject={subject} disabled={busy} onChange={setSubject} />
      <div className="@container border-y border-[var(--den-list-line)]">
        <div className="grid min-h-11 grid-cols-1 items-center gap-x-4 gap-y-1 py-1 @[40rem]:grid-cols-[minmax(0,1fr)_23rem]">
          <div className="min-w-0 text-[13px]">
            <div className="truncate font-medium leading-5">Using {detail.secret.name}</div>
            {access.notice ? <div className={`truncate leading-5 ${muted}`}>{access.notice}</div> : null}
          </div>
          <AccessChoiceGroup
            label={`Approval for ${detail.secret.name}`}
            pressed={access.pressed}
            defaultLabel={access.defaultLabel}
            disabled={() => !canManage || busy || access.lockedByEveryone}
            onChoose={(rule) => void save(rule)}
          />
        </div>
      </div>
      {detail.rules.length > 0 ? (
        <div data-testid="secret-rules-set">
          <DetailRows rows={detail.rules.map((rule) => ({ label: subjectName(rule.subjectKind, rule.subjectId), value: accessLabels[rule.rule] }))} />
        </div>
      ) : null}
    </section>
  );
}

function SecretDetailContent({
  org,
  orgSlug,
  secretId,
  canManage,
  canShareWithEveryone,
}: {
  org: DenOrgContext;
  orgSlug: string | null;
  secretId: string;
  canManage: boolean;
  canShareWithEveryone: boolean;
}) {
  const router = useRouter();
  const orgId = org.organization.id;
  const detailQuery = useOrgSecretDetail(orgId, secretId);
  const agentsQuery = useOrgAgentsForSecrets(orgId, orgFeatureEnabled(org, "personalAgents") && canManage);
  const activityQuery = useOrgSecretActivity(orgId, secretId);
  const rotateSecret = useRotateOrgSecret(orgId, secretId);
  const deleteSecret = useDeleteOrgSecret(orgId);
  const allowUse = useAllowSecretBlindUse(orgId, secretId);
  const revokeUse = useRevokeSecretBlindUse(orgId, secretId);

  const [replacementValue, setReplacementValue] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (detailQuery.isPending) return <ItemPage><ItemRowsSkeleton label="Loading the secret" /></ItemPage>;
  if (detailQuery.isError || !detailQuery.data) {
    return <ItemPage><DenNotice tone="error" message="Secret not found in this organization." /></ItemPage>;
  }

  const detail = detailQuery.data;
  const { secret, blindUse } = detail;
  const draft = accessDraft(detail);
  const savingAccess = allowUse.isPending || revokeUse.isPending;
  const agents = blindUse.principals.filter((principal) => principal.kind === "agent");
  const agentOptions = (agentsQuery.data?.items ?? [])
    .filter((agent) => !agents.some((principal) => principal.agentId === agent.id))
    .map((agent) => ({ id: agent.id, name: agent.name, detail: "Agent" }));

  async function attempt(fallback: string, action: () => Promise<unknown>) {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : fallback);
    }
  }

  async function changeAccess(next: AccessDraft) {
    await attempt("Could not change who can use it. Try again.", async () => {
      const added = accessChange(draft, next);
      const removed = accessChange(next, draft);
      if (added) await allowUse.mutateAsync(added);
      if (removed) await revokeUse.mutateAsync(removed);
    });
  }

  async function handleReplace(event: React.FormEvent) {
    event.preventDefault();
    await attempt("Could not replace the value. Try again.", async () => {
      await rotateSecret.mutateAsync(replacementValue);
      setReplacementValue("");
      setReplacing(false);
    });
  }

  async function remove() {
    await deleteSecret.mutateAsync(secret.id);
    router.push(getSecretsRoute(orgSlug));
  }

  return (
    <ItemPage testId="org-secret-detail">
      <ItemHeader
        back={{ href: getSecretsRoute(orgSlug), label: "Secrets" }}
        logo={<IconTile icon={KeyRound} />}
        title={secret.name}
        actions={canManage ? <ItemMenu size="md" label={`More for ${secret.name}`} entries={[removeEntry(secret.name, remove)]} /> : undefined}
      />

      {actionError ? <p className="text-[13px] text-red-600" role="alert">{actionError}</p> : null}
      {isRetired(secret) ? <DenNotice tone="warning" message={RETIRED_KIND} /> : null}

      <DetailRows
        rows={[
          { label: "Kind", value: KIND_LABELS[secret.secretType] },
          { label: "Used for", value: formatTarget(secret) },
          { label: "Where it is used", value: formatBoundary(secret) },
          { label: "Last used", value: secret.lastUsedAt ? formatWhen(secret.lastUsedAt) : "Never" },
        ]}
      />

      <section className="flex flex-col gap-2.5">
        <SectionTitle title="Value" meta={`Version ${secret.secretVersion}, hidden`} />
        <form onSubmit={(event) => void handleReplace(event)} className="flex flex-col gap-3">
          <DenSecretInput
            value={replacementValue}
            onChange={setReplacementValue}
            saved
            replacing={replacing}
            onReplacingChange={setReplacing}
            disabled={!canManage || isRetired(secret)}
            placeholder="Enter the new value"
            replaceTestId="secret-replace-value"
          />
          {replacing && replacementValue.trim().length >= 4 ? (
            <div className="flex justify-end">
              <DenButton type="submit" size="sm" loading={rotateSecret.isPending}>Save new value</DenButton>
            </div>
          ) : null}
        </form>
      </section>

      <section className="flex flex-col gap-2.5" data-testid="secret-who-can-use-it">
        <SectionTitle title="Who can use it" meta="None of them can read it" />
        <WhoCanUseIt
          value={draft}
          onChange={(next) => void changeAccess(next)}
          members={org.members}
          teams={org.teams}
          owner={null}
          canShareWithEveryone={canShareWithEveryone}
          everyoneOffDescription={nobodyYet(draft)}
          disabled={!canManage || savingAccess}
        />
        {agents.length > 0 || agentOptions.length > 0 ? (
          <div className="flex flex-col divide-y divide-[var(--den-list-line)] border-b border-[var(--den-list-line)]" data-testid="secret-agents">
            {agents.map((agent) => (
              <AccessRow
                key={agent.memberId}
                lead={<IconTile icon={Bot} />}
                title={agent.name ?? "Agent"}
                description="Agent. Uses it on its own, for anyone who can use the agent."
                trailing={agent.agentId ? (
                  <RemoveButton
                    label={`Remove ${agent.name ?? "agent"}`}
                    disabled={!canManage || savingAccess}
                    onClick={() => void attempt("Could not remove the agent. Try again.", () => revokeUse.mutateAsync({ agentIds: [agent.agentId ?? ""] }))}
                  />
                ) : null}
                testId="access-agent"
              />
            ))}
            {canManage && agentOptions.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 py-3">
                <AddPicker
                  kind="agent"
                  options={agentOptions}
                  disabled={savingAccess}
                  onAdd={(agentIds) => void attempt("Could not add the agent. Try again.", () => allowUse.mutateAsync({ agentIds }))}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <SecretRules org={org} detail={detail} canManage={canManage} onError={setActionError} />

      <section className="flex flex-col gap-2.5" data-testid="secret-activity">
        <SectionTitle title="Activity" />
        {activityQuery.isPending ? <ItemRowsSkeleton label="Loading activity" rows={2} /> : null}
        {activityQuery.isError ? <p className="text-[13px] text-red-600" role="alert">Could not load this secret&apos;s activity.</p> : null}
        {activityQuery.data && activityQuery.data.activity.length === 0 ? (
          <p className={`border-y border-[var(--den-list-line)] py-3 ${muted}`}>Not used yet.</p>
        ) : null}
        {activityQuery.data && activityQuery.data.activity.length > 0 ? (
          <ItemPanel>
            {activityQuery.data.activity.map((entry) => {
              const who = entry.member.name ?? entry.member.email ?? "A removed person";
              return (
                <AccessRow
                  key={entry.id}
                  lead={<Avatar name={who} />}
                  title={entry.agent ? `${who} with agent ${entry.agent.name ?? "removed"}` : who}
                  description={`${entry.target}, from ${SURFACE_LABELS[entry.surface]}, ${formatWhen(entry.at)}`}
                  trailing={(
                    <DenBadge size="sm" tone={entry.outcome === "released" ? "success" : "neutral"}>
                      {OUTCOME_LABELS[entry.outcome]}
                      {entry.outcome === "released" && entry.approval ? `, approved ${entry.approval}` : ""}
                    </DenBadge>
                  )}
                  testId="secret-activity-row"
                />
              );
            })}
          </ItemPanel>
        ) : null}
      </section>
    </ItemPage>
  );
}
