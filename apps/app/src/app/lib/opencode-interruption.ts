import type { Client } from "../types";
import type { Message, Part } from "@opencode-ai/sdk/v2/client";
import { createClient, createPromptMessageID, isPromptAdmissionUnknown, PromptAdmissionUnknownError, unwrap } from "./opencode";
import { isCloudEngineBaseUrl, isOpencodeV2BaseUrl, isOpencodeV2Client, type OpencodeV2Client, type UndeliveredInput } from "./opencode-v2-adapter";
import { engineDirectory } from "./session-ownership";

export function createSessionInterruptionClient(baseUrl: string, client: Client, directory?: string, token?: string): Client {
  return isOpencodeV2BaseUrl(baseUrl) ? client
    : createClient(baseUrl, directory?.trim() || undefined, { token, mode: "openwork" }, { desktopTransport: "main" });
}

type Submission = {
  messageID?: string;
  settled: boolean;
  error?: unknown;
  cancel: () => void;
  waitForTerminal?: boolean;
};
type Turn = {
  generation: number;
  submissions: Set<Submission>;
  interruption?: Promise<void>;
  stopping: boolean;
  needsStop: boolean;
  holds: number;
  listeners: Set<() => void>;
};
const turns = new Map<string, Turn>();

function turnFor(baseUrl: string, sessionID: string) {
  const key = JSON.stringify([baseUrl.replace(/\/+$/, ""), sessionID]);
  let turn = turns.get(key);
  if (!turn) {
    turn = { generation: 0, submissions: new Set(), stopping: false, needsStop: false, holds: 0, listeners: new Set() };
    turns.set(key, turn);
  }
  return turn;
}

export async function submitAfterInterruption<T>(baseUrl: string, sessionID: string, send: (afterStop: boolean) => Promise<T>, messageID?: string, waitForTerminal = false): Promise<T> {
  const turn = turnFor(baseUrl, sessionID);
  if (turn.holds) throw new Error("This conversation is being archived.");
  const generation = turn.generation;
  const interruption = turn.interruption;
  await interruption;
  if (turn.holds || turn.generation !== generation) throw new Error("Send cancelled by Stop.");
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Send cancelled by Stop."));
  });
  const submission: Submission = {
    messageID, settled: false, cancel, waitForTerminal,
  };
  const pending = send(interruption !== undefined).then(
    (result) => { submission.settled = true; return result; },
    (error: unknown) => { submission.settled = true; submission.error = error; throw error; },
  );
  turn.submissions.add(submission);
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    if (!waitForTerminal || (submission.error && !isPromptAdmissionUnknown(submission.error))) {
      turn.submissions.delete(submission);
    }
  }
}

function foregroundDelegations(messages: readonly { info: Message; parts: Part[] }[]) {
  const turnStart = messages.findLastIndex(({ info }) => info.role === "user");
  return messages.slice(Math.max(0, turnStart)).flatMap(({ parts }) => parts.filter((part) =>
    part.type === "tool" && ["task", "subagent"].includes(part.tool)
    && part.state.status !== "completed" && part.state.input.background !== true
    && !("metadata" in part.state && part.state.metadata?.background === true)));
}

export function submitImmediateSessionTurn<T>(
  baseUrl: string,
  client: Client,
  sessionID: string,
  messages: readonly { info: Message; parts: Part[] }[],
  send: (afterStop: boolean) => Promise<T>,
  options: { directory?: string; messageID?: string } = {},
): Promise<T> {
  if (!sessionWorkHeld(baseUrl, sessionID) && foregroundDelegations(messages).some((part) =>
    part.type === "tool" && ["pending", "running"].includes(part.state.status))) {
    void interruptSessionTurn(baseUrl, client, sessionID, options.directory);
  }
  return submitAfterInterruption(baseUrl, sessionID, send, options.messageID);
}

export function sendSessionCommand(baseUrl: string, client: Client, parameters: Parameters<Client["session"]["command"]>[0]) {
  const messageID = parameters.messageID ?? createPromptMessageID();
  return submitAfterInterruption(baseUrl, parameters.sessionID, async () => {
    const result = await client.session.command({ ...parameters, messageID }).catch((cause: unknown) => {
      throw new PromptAdmissionUnknownError({ cause, messageID });
    });
    if (result.error) {
      const status = result.response.status;
      if ((status >= 400 && status < 500 && status !== 408) || status === 501) {
        try { unwrap(result); }
        catch (error) { throw error instanceof Error ? Object.assign(error, { status }) : error; }
      }
      throw new PromptAdmissionUnknownError({ cause: result.error, messageID, timedOut: status === 408 || status === 504 });
    }
    return result;
  }, messageID, true);
}

export function sessionWorkHeld(baseUrl: string, sessionID: string) {
  return turnFor(baseUrl, sessionID).holds > 0;
}

export function holdSessionWork(baseUrl: string, sessionID: string) {
  const turn = turnFor(baseUrl, sessionID);
  turn.holds += 1;
  for (const listener of turn.listeners) listener();
  return () => {
    turn.holds -= 1;
    for (const listener of turn.listeners) listener();
  };
}

export function hasTerminalSessionReply(messages: readonly { info: Message; parts: Part[] }[], sessionID: string, messageID: string) {
  return messages.some(({ info }) => info.id === messageID && info.sessionID === sessionID && info.role === "user")
    && messages.some(({ info, parts }) => info.role === "assistant" && info.sessionID === sessionID
      && info.parentID === messageID && typeof info.time.completed === "number" && info.finish !== "tool-calls"
      && !parts.some((part) => part.type === "tool" && ["pending", "running"].includes(part.state.status)));
}

export function sessionHasPendingSubmission(baseUrl: string, sessionID: string, messages: readonly { info: Message; parts: Part[] }[] = []) {
  const turn = turnFor(baseUrl, sessionID);
  for (const submission of turn.submissions) {
    if (submission.settled && submission.waitForTerminal && submission.messageID
      && hasTerminalSessionReply(messages, sessionID, submission.messageID)) turn.submissions.delete(submission);
  }
  return turn.submissions.size > 0;
}

export function sessionNeedsStop(baseUrl: string, sessionID: string): boolean {
  return turnFor(baseUrl, sessionID).needsStop;
}

export function subscribeSessionInterruption(baseUrl: string, sessionID: string, listener: () => void): () => void {
  const turn = turnFor(baseUrl, sessionID);
  turn.listeners.add(listener);
  return () => { turn.listeners.delete(listener); };
}

type StoppedQuestions = (
  sessionID: string,
  rejected: ReadonlySet<string>,
  pending: ReadonlySet<string>,
  snapshotStartedAt: number,
) => void;

export function interruptSessionTurn(
  baseUrl: string,
  client: Client,
  sessionID: string,
  directory?: string,
  options: {
    timeoutMs?: number;
    admissionUnknown?: boolean;
    admissionMessageID?: string;
    onStopped?: () => void;
    onStoppedQuestions?: StoppedQuestions;
    restoreUndeliveredInput?: (input: UndeliveredInput[]) => void;
    durableInbox?: DurableInboxStop;
  } = {},
): Promise<void> {
  const turn = turnFor(baseUrl, sessionID);
  turn.generation += 1;
  if (turn.stopping && turn.interruption) return turn.interruption;
  turn.stopping = true;
  turn.needsStop = true;
  const pending = [...turn.submissions];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Stopping the previous turn timed out. Retry Stop before sending.")), options.timeoutMs ?? 15_000);
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
  });
  const engineStopsTree = isCloudEngineBaseUrl(baseUrl);
  const restore = options.restoreUndeliveredInput;
  const stopped = stopForegroundTree(client, sessionID, directory, pending, controller.signal, options.admissionUnknown === true, engineStopsTree, options.admissionMessageID, options.onStoppedQuestions, options.durableInbox);
  const withdrawal = restore && !engineStopsTree ? stopped.then(() => withdrawUndeliveredInput(client, sessionID, controller.signal)) : undefined;
  void withdrawal?.then((withdrawn) => { if (withdrawn.length > 0) restore?.(withdrawn); }, () => {});
  const interruption = Promise.race([withdrawal ?? stopped, deadline]).then(() => {
    options.onStopped?.();
    for (const submission of pending) turn.submissions.delete(submission);
    turn.interruption = undefined;
    turn.needsStop = false;
  }).finally(() => {
    clearTimeout(timer);
    controller.abort(new Error("Stop operation finished."));
    turn.stopping = false;
    for (const listener of turn.listeners) listener();
  });
  turn.interruption = interruption;
  for (const listener of turn.listeners) listener();
  void interruption.catch(() => {});
  return interruption;
}

export async function withdrawUndeliveredInput(client: Client, sessionID: string, signal?: AbortSignal): Promise<UndeliveredInput[]> {
  if (!isOpencodeV2Client(client)) return [];
  const listed = await client.listUndeliveredInput(sessionID, { signal }).catch(() => undefined);
  if (!listed?.data) return [];
  const withdrawn: UndeliveredInput[] = [];
  for (const item of listed.data) {
    if (signal?.aborted) break;
    const cancelled = await client.cancelUndeliveredInput(sessionID, item.id).catch(() => undefined);
    if (cancelled && cancelled.error === undefined) withdrawn.push(item);
  }
  return withdrawn;
}

type DurableInboxStop = {
  restore: (items: UndeliveredInput[]) => void;
  onIncomplete?: () => void;
};

async function interruptDurableInbox(
  client: OpencodeV2Client,
  sessionID: string,
  signal: AbortSignal,
  callbacks: DurableInboxStop,
  stop: () => Promise<void>,
): Promise<string[]> {
  let items: UndeliveredInput[];
  try {
    const listed = await client.listUndeliveredInput(sessionID, { signal });
    items = listed.response.status === 404 ? [] : unwrap(listed);
  } catch {
    signal.throwIfAborted();
    callbacks.onIncomplete?.();
    await stop();
    return [];
  }
  const allIds = [...new Set(items.map(({ id }) => id))];
  const ids = allIds.filter(id => /^msg_[a-zA-Z0-9_-]{1,236}$/.test(id)).slice(0, 50);
  if (ids.length !== allIds.length) callbacks.onIncomplete?.();
  if (ids.length === 0) {
    await stop();
    return [];
  }

  const result = await client.interruptWithInbox(sessionID, ids, { signal });
  const rejectedBody = result.response.status === 400;
  const withdrawn = rejectedBody ? undefined : unwrap(result).withdrawnInboxIds;
  const confirmed = withdrawn ?? [];
  if (withdrawn === undefined) {
    try {
      for (const id of ids) {
        const deleted = await client.cancelUndeliveredInput(sessionID, id, { signal });
        if (deleted.response.status === 404 || deleted.response.status === 409) continue;
        if (deleted.error !== undefined) unwrap(deleted);
        confirmed.push(id);
      }
    } catch {
      callbacks.onIncomplete?.();
    }
  }
  if (confirmed.length) callbacks.restore(items.filter(({ id }) => confirmed.includes(id)));
  if (rejectedBody) await stop();
  return confirmed;
}

async function stopForegroundTree(
  client: Client,
  rootID: string,
  directory: string | undefined,
  pending: readonly Submission[],
  signal: AbortSignal,
  admissionUnknown: boolean,
  engineStopsTree: boolean,
  admissionMessageID?: string,
  onStoppedQuestions?: StoppedQuestions,
  inboxStop?: DurableInboxStop,
) {
  const options = { signal };
  const durableInbox = isOpencodeV2Client(client) && client.durableInbox;
  const childrenInMessages = (sessionID: string, messages: readonly { info: Message; parts: Part[] }[]) => {
    return foregroundDelegations(messages).flatMap((part) => {
      if (part.type !== "tool") return [];
      const metadata = "metadata" in part.state ? part.state.metadata : undefined;
      const id = metadata?.sessionId ?? metadata?.sessionID;
      return typeof id === "string" && id !== sessionID ? [id] : [];
    });
  };
  const children = async (sessionID: string) => {
    signal.throwIfAborted();
    return childrenInMessages(sessionID, unwrap(await client.session.messages({ sessionID, directory }, options)));
  };
  const abort = async (sessionID: string) => {
    signal.throwIfAborted();
    unwrap(await client.session.abort({ sessionID, directory }, options));
  };
  const abortRoot = async () => {
    if (inboxStop && engineStopsTree && isOpencodeV2Client(client) && client.durableInbox) {
      return interruptDurableInbox(client, rootID, signal, inboxStop, () => abort(rootID));
    }
    await abort(rootID);
    return [];
  };
  const [aborted, rootResult, childResult, ownerResult] = await Promise.allSettled([
    abortRoot(),
    client.session.get({ sessionID: rootID, directory }, options).then(unwrap),
    engineStopsTree ? Promise.resolve<string[]>([]) : children(rootID),
    directory === undefined ? undefined : engineDirectory(client, directory, options),
  ]);
  if (aborted.status === "rejected") throw aborted.reason;
  if (rootResult.status === "rejected") throw rootResult.reason;
  if (childResult.status === "rejected") throw childResult.reason;
  if (ownerResult.status === "rejected") throw ownerResult.reason;
  const root = rootResult.value;
  const before = childResult.value;
  if (root.id !== rootID || (ownerResult.value !== undefined && root.directory !== ownerResult.value)) {
    throw new Error("Could not verify the conversation's workspace. Stop was not confirmed.");
  }
  const targets = new Set<string>();
  const stop = async (sessionID: string, knownChildren: string[] = []) => {
    signal.throwIfAborted();
    if (targets.has(sessionID)) return;
    if (targets.size >= 256) throw new Error("Too many delegated sessions to confirm Stop.");
    targets.add(sessionID);
    const before = await children(sessionID);
    if (!durableInbox || sessionID !== rootID) await abort(sessionID);
    const ids = new Set([...knownChildren, ...before, ...await children(sessionID)]);
    for (const id of ids) {
      signal.throwIfAborted();
      const child = unwrap(await client.session.get({ sessionID: id, directory }, options));
      if (child.parentID !== sessionID || child.directory !== root.directory) {
        throw new Error("Could not verify the delegated session owner. Stop was not confirmed.");
      }
      await stop(id);
    }
  };
  const waiting = new Set(pending);
  const reconciled = new Set<Submission>();
  const interruptedCommands = new Set<Submission>();
  while (waiting.size > 0) {
    signal.throwIfAborted();
    for (const submission of waiting) {
      if (submission.messageID && aborted.value.includes(submission.messageID)) {
        reconciled.add(submission);
        submission.cancel();
        waiting.delete(submission);
      } else if (submission.settled && !isPromptAdmissionUnknown(submission.error)
        && (!submission.waitForTerminal || submission.error)) waiting.delete(submission);
    }
    if (waiting.size === 0) break;
    if ([...waiting].some((submission) => submission.messageID !== undefined)) {
      const messages = unwrap(await client.session.messages({ sessionID: rootID, directory }, options));
      const statuses = unwrap(await client.session.status({ directory }, options));
      signal.throwIfAborted();
      if (!statuses[rootID] || statuses[rootID].type === "idle") {
        for (const submission of waiting) {
          const id = submission.messageID;
          if (id === undefined) continue;
          if (hasTerminalSessionReply(messages, rootID, id)) {
            reconciled.add(submission);
            submission.cancel();
            waiting.delete(submission);
          }
        }
      } else {
        const admitted = [...waiting].filter(submission => submission.waitForTerminal && !interruptedCommands.has(submission)
          && messages.some(({ info }) => info.role === "user" && info.sessionID === rootID && info.id === submission.messageID));
        if (admitted.length) {
          before.push(...childrenInMessages(rootID, messages));
          await abort(rootID);
          for (const submission of admitted) interruptedCommands.add(submission);
        }
      }
    }
    if (waiting.size > 0) await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  signal.throwIfAborted();
  if (engineStopsTree) targets.add(rootID);
  else await stop(rootID, before);
  const unknown = admissionUnknown && !(admissionMessageID && (aborted.value.includes(admissionMessageID) || hasTerminalSessionReply(
    unwrap(await client.session.messages({ sessionID: rootID, directory }, options)), rootID, admissionMessageID,
  )));
  if (unknown || pending.some((submission) => !reconciled.has(submission) && isPromptAdmissionUnknown(submission.error))) {
    throw new Error("The previous message's acceptance is still unknown. Check acceptance, then retry Stop.");
  }
  while (true) {
    signal.throwIfAborted();
    const statuses = unwrap(await client.session.status({ directory }, options));
    if ([...targets].every((id) => !statuses[id] || statuses[id].type === "idle")) break;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  if (!engineStopsTree) await withdrawRequests(client, targets, directory, options, onStoppedQuestions);
}

async function withdrawRequests(
  client: Client,
  sessions: ReadonlySet<string>,
  directory: string | undefined,
  options: { signal: AbortSignal },
  onStoppedQuestions?: StoppedQuestions,
) {
  if (isOpencodeV2Client(client)) {
    const ids = [...sessions];
    for (let index = 0; index < ids.length; index += 4) {
      if (options.signal.aborted) return;
      await Promise.all(ids.slice(index, index + 4).map(sessionID => Promise.allSettled([
        (async () => {
          const list = async () => unwrap(await client.listSessionQuestions({ sessionID }, options));
          let snapshotStartedAt = Date.now();
          const questions = await list();
          const rejected = new Set<string>();
          for (const { id: requestID } of questions) {
            options.signal.throwIfAborted();
            const result = await client.rejectSessionQuestion({ sessionID, requestID }, options).catch(() => undefined);
            if (result?.data === true) rejected.add(requestID);
          }
          if (onStoppedQuestions) {
            options.signal.throwIfAborted();
            let pending = questions;
            if (questions.length) {
              snapshotStartedAt = Date.now();
              pending = await list();
            }
            options.signal.throwIfAborted();
            onStoppedQuestions(sessionID, rejected, new Set(pending.map(question => question.id)), snapshotStartedAt);
          }
        })(),
        (async () => {
          const result = await client.v2.session.permission.list({ sessionID }, options);
          if (result.error && result.response?.status === 404) return;
          for (const { id: requestID } of unwrap(result).data) {
            if (options.signal.aborted) return;
            await client.v2.session.permission.reply({ sessionID, requestID, reply: "reject" }, options).catch(() => {});
          }
        })(),
      ])));
    }
    return;
  }

  try {
    const list = async () => unwrap(await client.question.list({ directory }, options));
    let snapshotStartedAt = Date.now();
    const questions = (await list()).filter(question => sessions.has(question.sessionID));
    const rejected = new Map<string, Set<string>>();
    for (const question of questions) {
      try {
        if (!unwrap(await client.question.reject({ requestID: question.id, directory }, options))) continue;
        const ids = rejected.get(question.sessionID) ?? new Set<string>();
        ids.add(question.id);
        rejected.set(question.sessionID, ids);
      } catch {
        break;
      }
    }
    if (onStoppedQuestions) {
      options.signal.throwIfAborted();
      let pending = questions;
      if (questions.length) {
        snapshotStartedAt = Date.now();
        pending = await list();
      }
      options.signal.throwIfAborted();
      const pendingBySession = new Map<string, Set<string>>();
      for (const question of pending) {
        if (!sessions.has(question.sessionID)) continue;
        const ids = pendingBySession.get(question.sessionID) ?? new Set<string>();
        ids.add(question.id);
        pendingBySession.set(question.sessionID, ids);
      }
      for (const sessionID of sessions) {
        onStoppedQuestions(sessionID, rejected.get(sessionID) ?? new Set(), pendingBySession.get(sessionID) ?? new Set(), snapshotStartedAt);
      }
    }
  } catch {
  }
  try {
    const permissions = unwrap(await client.permission.list({ directory }, options));
    for (const permission of permissions) {
      if (sessions.has(permission.sessionID)) unwrap(await client.permission.reply({ requestID: permission.id, reply: "reject", directory }, options));
    }
  } catch {
  }
}
