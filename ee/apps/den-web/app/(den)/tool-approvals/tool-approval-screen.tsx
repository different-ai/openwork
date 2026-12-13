"use client";

import { toolApprovalListSchema, type ToolApproval, type ToolApprovalDecision } from "@openwork/types/den/tool-permissions";
import { LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AuthPanel } from "../_components/auth-panel";
import { MemberAuthCheckError } from "../_components/member-auth-guard";
import { SetupFrame } from "../_components/setup-frame";
import { SetupErrorLine, SetupFacts, SetupLine, SetupPanelBody, SetupSkeletonRows, SetupStatus } from "../_components/setup-frame-parts";
import { DenButton } from "../_components/ui/button";
import { requestJson } from "../_lib/den-flow";
import { orgFeatureEnabled, parseOrgContextPayload } from "../_lib/den-org";
import { ORG_SCOPE_HEADER } from "../_lib/org-scope";
import { useDenFlow } from "../_providers/den-flow-provider";

type Target = { orgId: string; approvalId: string };
type State =
  | { kind: "loading" | "unavailable" | "locked" | "error" }
  | { kind: "pending"; approval: ToolApproval; workspace: string }
  | { kind: "saved"; decision: ToolApprovalDecision };

function scopedRequest(orgId: string, signal?: AbortSignal): RequestInit {
  return { headers: { [ORG_SCOPE_HEADER]: orgId }, cache: "no-store", signal };
}

async function checkWorkspace(orgId: string, userId: string, signal?: AbortSignal) {
  const { response, payload } = await requestJson("/v1/org", scopedRequest(orgId, signal));
  if ([401, 403, 404].includes(response.status)) return { kind: "unavailable" } as const;
  if (!response.ok) throw new Error("Could not load workspace");
  const workspace = parseOrgContextPayload(payload);
  if (!workspace || workspace.organization.id !== orgId || workspace.currentMember.userId !== userId) {
    return { kind: "unavailable" } as const;
  }
  if (!orgFeatureEnabled(workspace, "browserToolApprovals")) return { kind: "locked" } as const;
  return { kind: "enabled", name: workspace.organization.name } as const;
}

function ReviewFrame({ title = "Review tool request", children }: { title?: string; children: ReactNode }) {
  return <SetupFrame single title={title} description=""><SetupPanelBody>{children}</SetupPanelBody></SetupFrame>;
}

export function ToolApprovalScreen({ target }: { target: Target | null }) {
  const { user, sessionHydrated, memberAuthCheckStatus } = useDenFlow();
  if (!target) return <ReviewFrame><SetupLine>This review link is incomplete. Open the link from the app that asked for approval.</SetupLine></ReviewFrame>;
  if (memberAuthCheckStatus === "error") return <ReviewFrame><MemberAuthCheckError /></ReviewFrame>;
  if (!sessionHydrated) return <ReviewFrame><SetupSkeletonRows count={2} /></ReviewFrame>;
  if (!user) return <ReviewFrame title="Sign in to review a tool request">
    <SetupLine>Use the OpenWork account connected to the app that requested approval.</SetupLine>
    <AuthPanel bare hideIntro emailFirstFlow signInOnly />
  </ReviewFrame>;
  return <ToolApprovalReview key={`${user.id}:${target.orgId}:${target.approvalId}`} {...target} userId={user.id} />;
}

function ToolApprovalReview({ orgId, approvalId, userId }: Target & { userId: string }) {
  const { signOut } = useDenFlow();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState<ToolApprovalDecision | null>(null);
  const [saveError, setSaveError] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const workspace = await checkWorkspace(orgId, userId, controller.signal);
      if (workspace.kind !== "enabled") return workspace;
      const { response, payload } = await requestJson("/v1/tool-approvals", scopedRequest(orgId, controller.signal));
      if ([401, 403, 404].includes(response.status)) return { kind: "unavailable" } as const;
      if (!response.ok) throw new Error("Could not load request");
      const approval = toolApprovalListSchema.parse(payload).items.find((item) =>
        item.id === approvalId && item.status === "pending" && item.context.kind === "chat");
      return approval ? { kind: "pending", approval, workspace: workspace.name } as const : { kind: "unavailable" } as const;
    }
    void load().then((result) => {
      if (!controller.signal.aborted) setState(result);
    }).catch(() => {
      if (!controller.signal.aborted) setState({ kind: "error" });
    });
    return () => {
      controller.abort();
      inFlight.current?.abort();
    };
  }, [orgId, approvalId, userId, attempt]);

  async function decide(decision: ToolApprovalDecision) {
    if (state.kind !== "pending" || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(decision);
    setSaveError(false);
    try {
      const workspace = await checkWorkspace(orgId, userId, controller.signal);
      if (controller.signal.aborted) return;
      if (workspace.kind !== "enabled") {
        setState(workspace);
        return;
      }
      const { response } = await requestJson(`/v1/tool-approvals/${encodeURIComponent(approvalId)}/decision`, {
        ...scopedRequest(orgId, controller.signal), method: "POST", body: JSON.stringify({ decision }),
      });
      if (controller.signal.aborted) return;
      if ([401, 403, 404, 409].includes(response.status)) {
        setState({ kind: "unavailable" });
        return;
      }
      if (!response.ok) throw new Error("Could not save decision");
      setState({ kind: "saved", decision });
      void requestJson("/v1/org/feature-usage", {
        ...scopedRequest(orgId), method: "POST", body: JSON.stringify({ features: ["browserToolApprovals"] }), keepalive: true,
      }, 10_000).catch(() => {});
    } catch {
      if (!controller.signal.aborted) setSaveError(true);
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (!controller.signal.aborted) setSaving(null);
    }
  }

  return <ReviewFrame>
    {state.kind === "loading" && <SetupSkeletonRows count={2} />}
    {state.kind === "unavailable" && <>
      <SetupStatus title="This request is no longer available" line="It may have expired or already been decided. Only the account that was asked can review it." />
      <DenButton variant="secondary" className="self-start" onClick={() => void signOut()}>Sign out to use another account</DenButton>
    </>}
    {state.kind === "locked" && <SetupStatus icon={<LockKeyhole size={18} />} title="Browser approval is off" line="Open OpenWork Desktop to review your pending requests." />}
    {state.kind === "error" && <>
      <SetupErrorLine>Couldn’t load this request.</SetupErrorLine>
      <DenButton variant="secondary" className="self-start" onClick={() => { setState({ kind: "loading" }); setAttempt(attempt + 1); }}>Try again</DenButton>
    </>}
    {state.kind === "pending" && <>
      <SetupFacts rows={[
        { label: "Tool", value: <span className="whitespace-normal break-all">{state.approval.toolTitle}</span> },
        { label: "Connection", value: <span className="whitespace-normal break-all">{state.approval.connectionName}</span> },
        { label: "Workspace", value: <span className="whitespace-normal break-all">{state.workspace}</span> },
        { label: "Requested", value: <time dateTime={state.approval.createdAt}>{new Date(state.approval.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time> },
      ]} />
      <SetupLine>Allow once permits the next use of this tool on this connection from a chat on your account. It does not verify the inputs. If you don’t recognize the request, deny it.</SetupLine>
      {saveError && <SetupErrorLine>Couldn’t confirm your decision. Try again to check whether the request is still open.</SetupErrorLine>}
      <div className="flex flex-wrap justify-end gap-2">
        <DenButton variant="secondary" disabled={saving !== null} loading={saving === "deny"} onClick={() => void decide("deny")}>Deny</DenButton>
        <DenButton disabled={saving !== null} loading={saving === "allow_once"} onClick={() => void decide("allow_once")}>Allow once</DenButton>
      </div>
    </>}
    {state.kind === "saved" && (state.decision === "allow_once"
      ? <SetupStatus title="Allowed once" line="The tool hasn’t run. Return to the app that asked and tell it to try again when you’re ready." />
      : <SetupStatus title="Request denied" line="You didn’t grant permission. The app can’t use this request to run the tool." />)}
  </ReviewFrame>;
}
