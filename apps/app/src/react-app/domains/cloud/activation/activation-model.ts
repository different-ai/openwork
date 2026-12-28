import {
  activationChecklistPresentation,
  activationProgress,
  nextActivationStep,
  orderedActivationSteps,
  type ActivationClientEvent,
  type ActivationState,
  type ActivationStep,
  type ActivationStepId,
} from "@openwork/types/den/activation";
import { currentLocale, t } from "@/i18n";

export type ActivationRowAction = "invite" | "skill" | "provider" | "gateway" | "connect";

export type ActivationRow = {
  id: ActivationStepId;
  title: string;
  state: "done" | "open" | "locked";
  line: string | null;
  action: { kind: ActivationRowAction; label: string } | null;
};

const ACTIONS: Partial<Record<ActivationStepId, { kind: ActivationRowAction; label: string }>> = {
  invite_teammate: { kind: "invite", label: "activation.action_invite" },
  use_skill: { kind: "skill", label: "activation.action_try_skill" },
  own_provider: { kind: "provider", label: "activation.action_add_key" },
  gateway_provider: { kind: "gateway", label: "activation.action_share" },
  connector: { kind: "connect", label: "activation.action_connect" },
};

const STEP_TITLE_KEYS: Record<ActivationStepId, string> = {
  first_response: "activation.first_response",
  invite_teammate: "activation.invite_teammate",
  use_skill: "activation.use_skill",
  own_provider: "activation.own_provider",
  gateway_provider: "activation.gateway_provider",
  connector: "activation.connector",
};

const DETAIL_KEYS = new Map([
  ["Your key, on this device", "activation.key_on_device"],
  ["Models from your organization", "activation.organization_models"],
  ["Your team manages models", "activation.team_manages_models"],
  ["Connected on this device", "activation.connected_on_device"],
]);

function activationDetail(step: ActivationStep): string | null {
  const detail = step.done ? step.detail : step.lockedReason;
  if (!detail) return !step.done && step.optional ? t("activation.optional_alone") : null;
  const key = DETAIL_KEYS.get(detail);
  if (key) return t(key);
  if (step.id === "first_response") {
    const seconds = /^Answered in (\d+(?:\.\d)?) s$/.exec(detail)?.[1];
    if (seconds) {
      const precision = seconds.includes(".") ? 1 : 0;
      return t("activation.answered_in", { seconds: Number(seconds).toLocaleString(currentLocale(), {
        minimumFractionDigits: precision,
        maximumFractionDigits: precision,
        useGrouping: false,
      }) });
    }
  }
  if (step.id === "invite_teammate") {
    const invitations = /^(\d+) joined, (\d+) invited$/.exec(detail);
    if (invitations) return t("activation.invites", { joined: invitations[1], invited: invitations[2] });
  }
  return detail;
}

export type ActivationCardModel =
  | { presentation: "hidden" }
  | { presentation: "next" | "full"; done: number; total: number; next: string | null; rows: ActivationRow[]; dismissed: boolean };

function activationRow(step: ActivationStep): ActivationRow {
  const state = step.done ? "done" : step.lockedReason ? "locked" : "open";
  const action = state === "open" ? ACTIONS[step.id] : undefined;
  return {
    id: step.id,
    title: t(STEP_TITLE_KEYS[step.id]),
    state,
    line: activationDetail(step),
    action: action ? { kind: action.kind, label: t(action.label) } : null,
  };
}

function focusedActivationSteps(state: ActivationState): ActivationStep[] {
  const steps = orderedActivationSteps(state);
  const step = (id: ActivationStepId): ActivationStep => steps.find((entry) => entry.id === id) ?? { id, done: false };
  const invite = step("invite_teammate");
  const ownProvider = step("own_provider");
  const gateway = step("gateway_provider");
  return [
    step("first_response"),
    ...(invite.applicable === true ? [invite] : []),
    step("connector"),
    ...(gateway.done && (!ownProvider.done || ownProvider.applicable === false)
      ? [{ id: ownProvider.id, done: true, detail: "Models from your organization" }]
      : ownProvider.applicable !== false ? [ownProvider] : []),
  ];
}

export function activationCardModel(state: ActivationState | null | undefined, options: { hidden?: boolean; onboardingImprovement?: boolean } = {}): ActivationCardModel {
  if (!state || options.hidden) return { presentation: "hidden" };
  if (options.onboardingImprovement) {
    const steps = focusedActivationSteps(state);
    if (!steps[0]?.done) return { presentation: "hidden" };
    const required = steps.filter((step) => step.done || !step.optional);
    const done = required.filter((step) => step.done).length;
    const next = required.find((step) => !step.done && !step.lockedReason);
    if (done === required.length) return { presentation: "hidden" };
    return {
      presentation: state.dismissed ? "next" : "full",
      done,
      total: required.length,
      next: next ? t(STEP_TITLE_KEYS[next.id]) : null,
      dismissed: state.dismissed,
      rows: steps.map(activationRow),
    };
  }
  const presentation = activationChecklistPresentation(state);
  if (presentation === "hidden") return { presentation: "hidden" };
  const progress = activationProgress(state);
  const next = nextActivationStep(state);
  return {
    presentation,
    done: progress.done,
    total: progress.total,
    next: next ? t(STEP_TITLE_KEYS[next.id]) : null,
    dismissed: state.dismissed,
    rows: orderedActivationSteps(state).map(activationRow),
  };
}

export function shouldReportActivationEvent(state: ActivationState | null | undefined, step: ActivationClientEvent): boolean {
  if (!state) return false;
  if (step === "dismiss") return !state.dismissed;
  return orderedActivationSteps(state).some((entry) => entry.id === step && !entry.done);
}

export function createActivationReporter<Scope extends { key: string }>(input: {
  readState: (scope: Scope) => ActivationState | null | undefined;
  send: (scope: Scope, step: ActivationClientEvent, durationMs: number | undefined) => Promise<ActivationState | null>;
  onState: (scope: Scope, state: ActivationState) => void;
}) {
  const inFlight = new Set<string>();
  return async function report(scope: Scope, step: ActivationClientEvent, durationMs?: number): Promise<boolean> {
    if (!shouldReportActivationEvent(input.readState(scope), step)) return false;
    const key = `${scope.key}:${step}`;
    if (inFlight.has(key)) return false;
    inFlight.add(key);
    try {
      const next = await input.send(scope, step, durationMs);
      if (next) input.onState(scope, next);
      return true;
    } catch {
      return false;
    } finally {
      inFlight.delete(key);
    }
  };
}

const BUILT_IN_PROVIDER_ID = "opencode";

export function hasVerifiedDeviceProvider(
  health: {
    entries: Readonly<Record<string, { status: string }>>;
    workspaceScopes: Readonly<Record<string, string>>;
  },
  managed: (providerId: string) => boolean,
): boolean {
  return Object.entries(health.entries).some(([key, entry]) => {
    if (entry.status !== "verified") return false;
    let parsed: unknown;
    try { parsed = JSON.parse(key); } catch { return false; }
    if (!Array.isArray(parsed)) return false;
    const [workspaceId, providerId]: unknown[] = parsed;
    if (typeof workspaceId !== "string" || typeof providerId !== "string") return false;
    const id = providerId.trim();
    return health.workspaceScopes[workspaceId] === "device" && Boolean(id) && id.toLowerCase() !== BUILT_IN_PROVIDER_ID && !managed(id);
  });
}

export function hasDeviceConnection(statuses: Readonly<Record<string, { status: string }>> | null | undefined): boolean {
  return Object.entries(statuses ?? {}).some(([name, entry]) => entry.status === "connected" && !name.trim().toLowerCase().startsWith("openwork"));
}

export function draftUsesSkill(parts: readonly { type: string }[] | undefined): boolean {
  return Boolean(parts?.some((part) => part.type === "skill" || part.type === "connect-skill"));
}

export function activationHiddenStorageKey(input: { origin: string; organizationId: string; principalId: string }): string {
  return `openwork.activation.hidden:${input.origin}:${input.organizationId}:${input.principalId}`;
}
