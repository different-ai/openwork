export type ArtifactConversationState = "idle" | "creating" | "created" | "handoff" | "unknown";

const UNKNOWN_OUTCOME = "A conversation may have been created. Check your workspace conversations before starting another. This action will not create another conversation.";
const KNOWN_HANDOFF = "Conversation created, but could not be opened with its starter. Use Open conversation to finish opening the same conversation.";

export function artifactConversationNotice(state: ArtifactConversationState) {
  return state === "unknown" ? UNKNOWN_OUTCOME : state === "handoff" ? KNOWN_HANDOFF : null;
}

type StartArtifactConversation<Created> = {
  targetKey: string;
  blocker: string | null;
  prompt: string;
  isCurrent: (created?: Created) => boolean;
  onStateChange: (state: ArtifactConversationState) => void;
  prepare: () => Promise<() => Promise<Created>>;
  onCreated?: (created: Created) => void;
  saveDraft: (created: Created, prompt: string) => "saved" | "conflict" | "unavailable";
  open: (created: Created) => void;
};

export function createArtifactConversation<Created>() {
  let busy = false;
  let unknown = false;
  let awaitingNavigation = false;
  let attempt: { targetKey: string; prompt: string; created: Created } | null = null;
  return {
    confirmOpened(targetKey: string, isOpened: (created: Created) => boolean) {
      if (!attempt || !awaitingNavigation || attempt.targetKey !== targetKey || !isOpened(attempt.created)) return false;
      attempt = null;
      awaitingNavigation = false;
      return true;
    },
    async start(input: StartArtifactConversation<Created>) {
      if (busy) return;
      if (unknown) throw new Error(UNKNOWN_OUTCOME);
      if (attempt && attempt.targetKey !== input.targetKey) {
        throw new Error("Conversation created in the original workspace. Return to that workspace and connection to open it. No new conversation was created.");
      }
      if (input.blocker) throw new Error(input.blocker);
      busy = true;
      awaitingNavigation = false;
      input.onStateChange("creating");
      let postStarted = false;
      try {
        if (!attempt) {
          const create = await input.prepare();
          if (!input.isCurrent()) throw new Error("Workspace changed.");
          postStarted = true;
          const created = await create();
          attempt = { targetKey: input.targetKey, prompt: input.prompt, created };
          input.onCreated?.(created);
        }
        if (!input.isCurrent(attempt.created)) throw new Error("Workspace changed.");
        if (input.saveDraft(attempt.created, attempt.prompt) !== "saved") throw new Error("Starter could not be saved.");
        awaitingNavigation = true;
        input.open(attempt.created);
        input.onStateChange(attempt ? "created" : "idle");
      } catch {
        if (attempt) {
          input.onStateChange("handoff");
          throw new Error(KNOWN_HANDOFF);
        }
        if (postStarted) {
          unknown = true;
          input.onStateChange("unknown");
          throw new Error(UNKNOWN_OUTCOME);
        }
        input.onStateChange("idle");
        throw new Error("No conversation was created. Check your workspace connection and try New artifact again.");
      } finally {
        busy = false;
      }
    },
  };
}
