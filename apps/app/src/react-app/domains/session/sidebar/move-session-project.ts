import type { ProjectMoveTarget } from "./chat-projects";

export type MoveSessionProjectDestination = Pick<ProjectMoveTarget, "workspaceId" | "groupId">;

export type MoveSessionProjectWorkspace = {
  id: string;
  path?: string;
  workspaceType?: string;
};

export type MoveSessionProjectDependencies = {
  workspace: (workspaceId: string) => MoveSessionProjectWorkspace | null;
  moveOnEngine: (input: { workspaceId: string; sessionId: string; directory: string }) => Promise<void>;
  ownedSideChatIds?: (workspaceId: string, sessionId: string) => readonly string[];
  assignedGroupId: (workspaceId: string, sessionId: string) => string | null;
  assignGroup: (workspaceId: string, sessionId: string, groupId: string | null) => void;
  reloadWorkspaces: (workspaceIds: readonly string[]) => Promise<void>;
  sessionListedIn?: (workspaceId: string, sessionId: string) => boolean;
  wait?: (ms: number) => Promise<void>;
};

const MOVE_SETTLE_ATTEMPTS = 20;
const MOVE_SETTLE_DELAY_MS = 150;

export async function moveSessionToProject(
  input: { session: { workspaceId: string; sessionId: string }; destination: MoveSessionProjectDestination },
  deps: MoveSessionProjectDependencies,
): Promise<readonly string[]> {
  const sourceId = input.session.workspaceId;
  const destinationId = input.destination.workspaceId;
  const sessionId = input.session.sessionId;
  if (sourceId === destinationId) {
    deps.assignGroup(destinationId, sessionId, input.destination.groupId);
    return [sessionId];
  }

  const source = deps.workspace(sourceId);
  const destination = deps.workspace(destinationId);
  if (!source || !destination) throw new Error("That project is no longer available.");
  if ((source.workspaceType && source.workspaceType !== "local")
    || (destination.workspaceType && destination.workspaceType !== "local")) {
    throw new Error("Chats can only move between local projects.");
  }
  const directory = destination.path?.trim();
  if (!directory) throw new Error("This project has no folder to move this chat into.");

  const sideChatIds = deps.ownedSideChatIds?.(sourceId, sessionId) ?? [];
  const movedIds = [sessionId, ...sideChatIds];
  for (const movedId of movedIds) {
    await deps.moveOnEngine({ workspaceId: sourceId, sessionId: movedId, directory });
  }

  for (const movedId of movedIds) {
    if (deps.assignedGroupId(sourceId, movedId)) deps.assignGroup(sourceId, movedId, null);
  }
  if (input.destination.groupId) deps.assignGroup(destinationId, sessionId, input.destination.groupId);

  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < MOVE_SETTLE_ATTEMPTS; attempt++) {
    await deps.reloadWorkspaces([sourceId, destinationId]);
    const listedInDestination = deps.sessionListedIn?.(destinationId, sessionId);
    const listedInSource = deps.sessionListedIn?.(sourceId, sessionId);
    if (listedInDestination === undefined || (listedInDestination && listedInSource === false)) return movedIds;
    if (attempt + 1 < MOVE_SETTLE_ATTEMPTS) await wait(MOVE_SETTLE_DELAY_MS);
  }
  return movedIds;
}
