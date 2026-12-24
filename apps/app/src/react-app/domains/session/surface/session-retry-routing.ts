import type { OpencodeSessionErrorPresentation } from "../sync/session-error";

export function routeSessionRetry(input: {
  gatewayCovers: (presentation?: OpencodeSessionErrorPresentation | null) => boolean;
  transcript: { presentation: OpencodeSessionErrorPresentation | null } | null;
  direct?: { presentation?: OpencodeSessionErrorPresentation; available: boolean };
}) {
  const hideTranscriptError = Boolean(input.transcript?.presentation?.recoveryPrompt && input.gatewayCovers(input.transcript.presentation));
  const hideDirectError = Boolean(input.direct?.available && input.gatewayCovers(input.direct.presentation));
  const transcriptCanRetry = input.transcript !== null && input.transcript.presentation?.recoveryPrompt !== null;
  const owner = input.direct
    ? input.direct.available ? (hideDirectError ? "gateway-direct" : "direct") : null
    : transcriptCanRetry ? (hideTranscriptError ? "gateway-transcript" : "transcript") : null;
  return { owner, hideDirectError, hideTranscriptError };
}
