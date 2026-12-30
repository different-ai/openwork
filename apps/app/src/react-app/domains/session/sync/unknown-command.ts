import type { TextPartInput } from "@opencode-ai/sdk/v2/client";
import fuzzysort from "fuzzysort";
import { cloudChatCommands } from "@/react-app/kernel/cloud-chat-commands";
import { isCloudEngineBaseUrl } from "@/app/lib/opencode-v2-adapter";
import type { ComposerDraft } from "@/app/types";

const COMMAND_LIST_TIMEOUT_MS = 4_000;

type NamedCommand = { name: string };

function editDistance(left: string, right: string) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const swap = left[row - 1] === right[column - 1] ? 0 : 1;
      current.push(Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + swap));
    }
    previous = current;
  }
  return previous[right.length];
}

export function closestCommandName(name: string, commands: NamedCommand[]) {
  const query = name.toLowerCase();
  const limit = query.length < 4 ? 1 : Math.max(2, Math.floor(query.length / 3));
  const near = commands
    .map((command) => ({ name: command.name, distance: editDistance(query, command.name.toLowerCase()) }))
    .filter((entry) => entry.distance <= limit)
    .sort((left, right) => left.distance - right.distance)[0];
  if (near) return near.name;
  return query.length > 1 ? fuzzysort.go(query, commands, { key: "name", limit: 1 })[0]?.obj.name : undefined;
}

async function readCommands(listCommands: () => Promise<NamedCommand[]>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      listCommands(),
      new Promise<NamedCommand[]>((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); }),
    ]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveDraftCommand(
  draft: ComposerDraft,
  listCommands: () => Promise<NamedCommand[]>,
  timeoutMs = COMMAND_LIST_TIMEOUT_MS,
): Promise<ComposerDraft> {
  const name = draft.command?.name;
  if (!name) return draft;
  const commands = await readCommands(listCommands, timeoutMs);
  if (commands.length === 0 || commands.some((command) => command.name === name)) return draft;
  return { ...draft, command: undefined, unknownCommand: { name, suggestion: closestCommandName(name, commands) } };
}

export async function resolveChatCommand(
  baseUrl: string,
  draft: ComposerDraft,
  listCommands: () => Promise<NamedCommand[]>,
): Promise<ComposerDraft> {
  if (!draft.command || !isCloudEngineBaseUrl(baseUrl)) return resolveDraftCommand(draft, listCommands);
  const name = draft.command.name;
  const command = cloudChatCommands.find(item => item.name === name);
  if (command) return { ...draft, command: undefined, cloudCommand: command.name };
  return resolveDraftCommand(draft, async () => [...cloudChatCommands]);
}

export function commandNoteParts(draft: ComposerDraft): Array<TextPartInput & { synthetic: true }> {
  const command = draft.cloudCommand && cloudChatCommands.find(item => item.name === draft.cloudCommand);
  if (command) return [{ type: "text", synthetic: true, text: command.instruction }];
  const unknown = draft.unknownCommand;
  if (!unknown) return [];
  const suggestion = unknown.suggestion ? ` The closest available name is /${unknown.suggestion}.` : "";
  return [{
    type: "text",
    synthetic: true,
    text: `"/${unknown.name}" is not a command or skill in this workspace, so no command ran and the message was sent as ordinary text.${suggestion} If the user seems to have meant a command, tell them it didn't run and name the closest match. Otherwise answer the message as written.`,
  }];
}
