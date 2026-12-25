import { unwrap } from "@/app/lib/opencode";
import { isOpencodeV2Client } from "@/app/lib/opencode-v2-adapter";
import type { Client, PendingQuestion } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { clearPrivateInput } from "../computer/computer-store";
import { isReservedConnectionQuestion } from "../surface/mcp-chat-reconnect";
import { questionKey, settleQuestionState } from "./session-sync";
import { t } from "@/i18n";

type SessionQuestions = {
  client: Client;
  workspaceId: string;
  sessionId: string;
  directory?: string;
};

async function listSessionQuestions({ client, sessionId, directory }: SessionQuestions, options?: { signal: AbortSignal }) {
  const result = isOpencodeV2Client(client)
    ? await client.listSessionQuestions({ sessionID: sessionId }, options)
    : await client.question.list({ directory }, options);
  return unwrap(result).filter(question => question.sessionID === sessionId);
}

async function settleAfterQuestionAction(
  context: SessionQuestions,
  requestID: string,
  action: () => Promise<boolean>,
  options?: { signal: AbortSignal },
  assertCurrent?: () => void,
) {
  try {
    if (!await action()) throw new Error(t("session.the_question_could_not_be_updated"));
  } catch (error) {
    assertCurrent?.();
    const questions = await listSessionQuestions(context, options).catch(() => undefined);
    if (!questions || questions.some(question => question.id === requestID)) throw error;
  }
  settleQuestionState(context.workspaceId, context.sessionId, requestID);
}

export function dismissSessionQuestion(
  context: SessionQuestions,
  requestID: string,
  options?: { signal: AbortSignal },
  assertCurrent?: () => void,
) {
  const { client, sessionId, directory } = context;
  return settleAfterQuestionAction(context, requestID, async () => unwrap(await (isOpencodeV2Client(client)
    ? client.rejectSessionQuestion({ sessionID: sessionId, requestID }, options)
    : client.question.reject({ requestID, directory }, options))), options, assertCurrent);
}

export function replyToSessionQuestion(context: SessionQuestions, requestID: string, answers: string[][]) {
  const { client, sessionId, directory } = context;
  return settleAfterQuestionAction(context, requestID, async () => unwrap(await (isOpencodeV2Client(client)
    ? client.replySessionQuestion({ sessionID: sessionId, requestID, answers })
    : client.question.reply({ requestID, directory, answers }))));
}

export function settleStoppedSessionQuestions(
  workspaceId: string,
  sessionId: string,
  rejected: ReadonlySet<string>,
  pending: ReadonlySet<string>,
  snapshotStartedAt: number,
) {
  const cached = getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? [];
  const gone = new Set(rejected);
  for (const question of cached) {
    if (question.receivedAt < snapshotStartedAt && !pending.has(question.id)) gone.add(question.id);
  }
  for (const requestID of gone) settleQuestionState(workspaceId, sessionId, requestID);
}

export async function submitAfterDismissingSessionQuestions<T>(
  context: SessionQuestions,
  assertCurrent: () => void,
  submit: () => Promise<T>,
  submitWithoutQuestion: () => Promise<T> = submit,
): Promise<T> {
  const { workspaceId, sessionId } = context;
  clearPrivateInput(sessionId);
  const options = { signal: AbortSignal.timeout(10_000) };
  const cached = getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? [];
  assertCurrent();
  const questions = await listSessionQuestions(context, options);
  const listed = new Set(questions.map(question => question.id));
  for (const question of cached) {
    if (!listed.has(question.id) && !isReservedConnectionQuestion(question)) settleQuestionState(workspaceId, sessionId, question.id);
  }
  for (const question of questions) {
    if (isReservedConnectionQuestion(question)) continue;
    assertCurrent();
    await dismissSessionQuestion(context, question.id, options, assertCurrent);
  }
  assertCurrent();
  return questions.length > 0 || cached.length > 0 ? submit() : submitWithoutQuestion();
}
