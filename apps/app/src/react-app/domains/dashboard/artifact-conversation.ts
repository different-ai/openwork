export type ArtifactConversationState = "idle" | "creating" | "waiting" | "created" | "handoff" | "unknown" | "failed";

export const ARTIFACT_ROUTE_WAIT = "The workspace was not ready to open a conversation. No conversation was created. Try again when the workspace is ready.";

const UNKNOWN_OUTCOME = "A conversation may have been created. Check your workspace conversations. New artifact won’t try again here because it could create a duplicate.";
const KNOWN_HANDOFF = "Conversation created. The starter may not have been saved. Use Open conversation to try opening the same conversation, or open it from the sidebar.";
const NO_CREATE = "No conversation was created. Check your workspace connection and try New artifact again.";

export function artifactConversationNotice(state: ArtifactConversationState) {
  if (state === "unknown") return UNKNOWN_OUTCOME;
  if (state === "handoff") return KNOWN_HANDOFF;
  return state === "failed" ? NO_CREATE : null;
}

export function artifactConversationTargetKey(scope: string, workspaceId: string) {
  return JSON.stringify([scope, workspaceId]);
}

type Endpoint = { baseUrl: string; mountedBaseUrl: string; workspaceId: string; opencodeBaseUrl: string; token: string };

export function sameArtifactConversationRoute(a: Endpoint, b: Endpoint | null) {
  return b !== null && a.baseUrl === b.baseUrl && a.mountedBaseUrl === b.mountedBaseUrl
    && a.workspaceId === b.workspaceId && a.opencodeBaseUrl === b.opencodeBaseUrl;
}

export function sameArtifactConversationConnection(a: Endpoint, b: Endpoint | null) {
  return sameArtifactConversationRoute(a, b) && a.token === b?.token;
}

export function artifactConversationReadyEndpoint<T extends Endpoint>(resolved: T | null, rendered: Endpoint | null, clientReady: boolean, hasWorkspaceError: boolean) {
  return resolved && (clientReady || hasWorkspaceError) && sameArtifactConversationConnection(resolved, rendered) ? resolved : null;
}

export function checkArtifactConversationEngine(routed: Endpoint, mounted: Endpoint | null, refresh: () => void) {
  if (sameArtifactConversationConnection(routed, mounted)) return true;
  if (mounted && routed.opencodeBaseUrl !== mounted.opencodeBaseUrl
    && sameArtifactConversationConnection({ ...routed, opencodeBaseUrl: mounted.opencodeBaseUrl }, mounted)) refresh();
  return false;
}

export function artifactConversationTargetsOpenRoute(input: { workspaceId: string; sessionId: string; routeWorkspaceId: string; selectedSessionId: string | null }) {
  return input.workspaceId === input.routeWorkspaceId && input.sessionId === input.selectedSessionId;
}

type SessionIdentity = { id: string; directory: string; time: { created: number } };

export function isSelectedArtifactConversation(input: {
  created: { endpoint: Endpoint; session: SessionIdentity };
  endpoint: Endpoint | null;
  workspaceId: string;
  routeWorkspaceId: string;
  selectedSession: SessionIdentity | undefined;
  verified: boolean;
}) {
  const { created, endpoint, selectedSession } = input;
  return !!selectedSession && artifactConversationTargetsOpenRoute({ ...input, sessionId: created.session.id, selectedSessionId: selectedSession.id })
    && sameArtifactConversationRoute(created.endpoint, endpoint) && (created.endpoint.token === endpoint?.token || input.verified)
    && selectedSession.directory === created.session.directory && selectedSession.time.created === created.session.time.created;
}

type StartArtifactConversation<Created> = {
  targetKey: string;
  blocker: string | null;
  prompt: string;
  isCurrent: (created?: Created) => boolean;
  onStateChange: (state: ArtifactConversationState) => void;
  prepare: () => Promise<() => Promise<Created>>;
  notAdmitted?: (error: unknown) => boolean;
  onCreated?: (created: Created) => void;
  hasDraftConflict: (created: Created, prompt: string) => boolean;
  saveDraft: (created: Created, prompt: string) => "saved" | "conflict" | "unavailable";
  open: (created: Created) => void;
};

type TargetAttempt<Created> = {
  state: ArtifactConversationState;
  created?: { session: Created; starter: string; saved: boolean };
};

export function createArtifactConversation<Created>() {
  const targets = new Map<string, TargetAttempt<Created>>();
  return {
    stateFor(targetKey: string) {
      return targets.get(targetKey)?.state ?? "idle";
    },
    pendingFor(targetKey: string) {
      return targets.get(targetKey)?.created?.session;
    },
    failureResetFor(targetKey: string) {
      const failed = targets.get(targetKey);
      if (failed?.state !== "failed") return undefined;
      return () => targets.get(targetKey) === failed && targets.delete(targetKey);
    },
    confirmOpened(targetKey: string, isOpened: (created: Created) => boolean) {
      const attempt = targets.get(targetKey);
      if (!attempt?.created || !isOpened(attempt.created.session)) return false;
      targets.delete(targetKey);
      return true;
    },
    async start(input: StartArtifactConversation<Created>) {
      const targetKey = input.targetKey;
      const previous = targets.get(targetKey);
      if (previous?.state === "creating") return;
      if (previous?.state === "unknown") throw new Error(UNKNOWN_OUTCOME);
      if (input.blocker) throw new Error(input.blocker);
      const attempt: TargetAttempt<Created> = { state: "creating", created: previous?.created };
      targets.set(targetKey, attempt);
      const publish = (state: ArtifactConversationState) => {
        if (targets.get(targetKey) !== attempt) return;
        attempt.state = state;
        input.onStateChange(state);
      };
      input.onStateChange("creating");
      let postStarted = false;
      try {
        if (!attempt.created) {
          const create = await input.prepare();
          if (!input.isCurrent()) {
            publish("waiting");
            return;
          }
          postStarted = true;
          const created = await create();
          attempt.created = { session: created, starter: input.prompt, saved: false };
          input.onCreated?.(created);
        }
        const { session, starter, saved } = attempt.created;
        if (!input.isCurrent(session)) throw new Error("Workspace changed.");
        if (saved) {
          if (input.hasDraftConflict(session, starter)) throw new Error("A different draft already exists.");
        } else {
          if (input.saveDraft(session, starter) !== "saved") throw new Error("Starter could not be saved.");
          attempt.created.saved = true;
        }
        input.open(session);
        publish("created");
      } catch (error) {
        if (attempt.created) {
          publish("handoff");
          throw new Error(KNOWN_HANDOFF);
        }
        if (postStarted && !input.notAdmitted?.(error)) {
          publish("unknown");
          throw new Error(UNKNOWN_OUTCOME);
        }
        publish("failed");
        throw new Error(NO_CREATE);
      }
    },
  };
}
