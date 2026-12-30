import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import { createClient } from "@/app/lib/opencode";
import { createClientV2, isOpencodeV2BaseUrl } from "@/app/lib/opencode-v2-adapter";
import { t } from "@/i18n";
import { askForFreeModel, freeModelQuestionOpen } from "../models/free-model-chain";
import { markComposerAutoSend, SESSION_WIDE_AUTO_SEND } from "../surface/composer-auto-send";
import { getSessionModelSelection } from "../surface/session-model-store";
import { presentOpencodeSessionError, type OpencodeSessionErrorPresentation } from "./session-error";

const RETRIES_BEFORE_SWITCH = 2;

type FailedRun = { sessionId: string; baseUrl: string; token: string; hasImages: () => boolean; model: { providerId: string; modelId: string } | undefined };

function askAfterFailedRun(run: FailedRun, { autoAccessWall: wall, kind }: Pick<OpencodeSessionErrorPresentation, "autoAccessWall" | "kind">) {
  const model = getSessionModelSelection(run.sessionId)?.model;
  if (!model || model.providerID !== run.model?.providerId || model.modelID !== run.model.modelId) return false;
  return askForFreeModel({ sessionId: run.sessionId, engine: run.baseUrl, model, failure: { wall, kind }, images: run.hasImages(), onAnswer: () => continueRun(run.sessionId) });
}

function continueRun(sessionId: string) {
  markComposerAutoSend(sessionId, { scopeKey: SESSION_WIDE_AUTO_SEND, composer: {
    draft: t("session.free_model_continue"), plainTextOnly: true, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null,
  } });
}

export function askAfterFreeModelError(run: FailedRun, presentation: OpencodeSessionErrorPresentation) {
  askAfterFailedRun(run, presentation);
}

export async function askAfterFreeModelRetries(run: FailedRun, status: SessionStatus) {
  if (status.type !== "retry" || status.attempt < RETRIES_BEFORE_SWITCH || !run.model || freeModelQuestionOpen(run.sessionId)) return;
  const { autoAccessWall, kind } = presentOpencodeSessionError({ name: "APIError", data: { message: status.message } });
  if (!askAfterFailedRun(run, { autoAccessWall, kind: kind === "generic" ? "provider-unavailable" : kind })) return;
  const client = isOpencodeV2BaseUrl(run.baseUrl) ? createClientV2(run.baseUrl, undefined, { token: run.token })
    : createClient(run.baseUrl, undefined, { token: run.token, mode: "openwork" });
  await client.session.abort({ sessionID: run.sessionId });
}
