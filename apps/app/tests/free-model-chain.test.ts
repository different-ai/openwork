import { beforeEach, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, FREE_MODELS_BEST_FIRST, KEYLESS_PROVIDER_ID } from "../src/app/constants";
import type { DesktopFreeAccessStatus } from "../src/app/lib/inference-access";
import { answerFreeModel, askForFreeModel, chatHasImages, freeModelForNewChat, freeModelQuestionOpen, freeModelStop, newChatFreeModelNotice, stopFreeModel, usableFreeModels, useFreeModelChain } from "../src/react-app/domains/session/models/free-model-chain";
import { getSessionModelSelection, useSessionModelStore } from "../src/react-app/domains/session/surface/session-model-store";
import { consumeComposerAutoSendPayload, getComposerAutoSendPayload } from "../src/react-app/domains/session/surface/composer-auto-send";
import { askAfterFreeModelError, askAfterFreeModelRetries } from "../src/react-app/domains/session/sync/free-model-fallback";
import { presentOpencodeSessionError } from "../src/react-app/domains/session/sync/session-error";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { providerListQueryKey } from "../src/react-app/infra/provider-list-query";
import { t } from "../src/i18n";

const NOW = 1_800_000_000_000;
const engine = "http://127.0.0.1:1/workspace/ws_test/opencode";
const [luna, beam, particle, solar, nemotron] = FREE_MODELS_BEST_FIRST;
const paid = { providerID: "deepseek", modelID: "deepseek-chat" };
const ready: DesktopFreeAccessStatus = { state: "ready", code: null, currentVersion: "1.0.0", minimumVersion: null, providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID,
  allowance: { resetsAt: new Date(NOW + 3_600_000).toISOString(), limitUsd: 1, usedUsd: 0, remainingUsd: 1 } };
const exhausted: DesktopFreeAccessStatus = { ...ready, state: "exhausted" };
const titles = (models: readonly { title: string }[]) => models.map((model) => model.title);

function offer(models: readonly { providerID: string; modelID: string }[], status?: DesktopFreeAccessStatus, seeing: readonly { modelID: string }[] = []) {
  const client = getReactQueryClient();
  client.clear();
  const ids = [...new Set(models.map((model) => model.providerID))];
  client.setQueryData(providerListQueryKey({ baseUrl: engine, directory: "" }), { connected: ids, default: {}, all: ids.map((id) => ({ id, name: id,
    models: Object.fromEntries(models.filter((model) => model.providerID === id).map((model) => [model.modelID, { capabilities: { input: { image: seeing.includes(model) } } }])) })) });
  if (status) client.setQueryData(["auto-access", "local"], status);
}

function fail(sessionId: string, model: { providerID: string; modelID: string }, error: unknown, images = false) {
  askAfterFreeModelError({ sessionId, baseUrl: engine, token: "", hasImages: () => images, model: { providerId: model.providerID, modelId: model.modelID } },
    presentOpencodeSessionError(error, undefined, model));
}
const chatModel = (sessionId: string) => getSessionModelSelection(sessionId)?.model.modelID;
const question = (sessionId: string) => useFreeModelChain.getState().notices[sessionId];
const status = (code: number) => ({ name: "APIError", data: { message: "Provider returned error", statusCode: code } });
const usedUp = { name: "APIError", data: { message: "The free Kilo models have reached their limit for now.", statusCode: 429, responseBody: JSON.stringify({ error: { code: "PROMOTION_MODEL_LIMIT_REACHED" } }) } };

beforeEach(() => {
  useFreeModelChain.setState({ stops: {}, notices: {} });
  useSessionModelStore.setState({ bySessionId: {} });
});

test("free models go from the best rated to the lowest rated", () => {
  expect(titles(usableFreeModels({ offered: FREE_MODELS_BEST_FIRST, stops: {}, starter: null }))).toEqual([
    "GPT-6 Luna", "Beam 1.0", "Particle-1", "Solar Mini 4.5", "Nemotron 3.5 Super VL", "Auto Free",
  ]);
});

test("a busy model stops the chat and asks, best rated first, and nothing moves until the person accepts", () => {
  offer([beam, particle, solar]);
  useSessionModelStore.getState().setModel("chat", beam, null);
  fail("chat", beam, status(503));
  expect(question("chat")).toMatchObject({ previous: beam, options: [particle, solar], reason: "unavailable" });
  expect(chatModel("chat")).toBe(beam.modelID);
  expect(getComposerAutoSendPayload("chat", "any owner")).toBeNull();
  answerFreeModel("chat", particle);
  expect(getSessionModelSelection("chat")?.model).toEqual({ providerID: particle.providerID, modelID: particle.modelID });
  expect(freeModelQuestionOpen("chat")).toBe(false);
  expect(consumeComposerAutoSendPayload("chat", "any owner")?.composer.draft).toBe(t("session.free_model_continue"));
  fail("chat", particle, status(404));
  expect(titles(question("chat")?.options ?? [])).toEqual(["Solar Mini 4.5"]);
});

test("a chat with images goes first to a model that can see them, and says which ones cannot", () => {
  offer([luna, beam, particle, solar, nemotron], ready, [luna, particle, nemotron]);
  useSessionModelStore.getState().setModel("chat", luna, null);
  fail("chat", luna, status(503), true);
  expect(question("chat")).toMatchObject({ options: [particle, nemotron, beam, solar], blind: [beam, solar] });
  answerFreeModel("chat", null);
  useFreeModelChain.setState({ stops: {} });
  fail("chat", luna, status(503));
  expect(question("chat")).toMatchObject({ options: [beam, particle, solar, nemotron], blind: [] });
});

test("a chat has images when any message carries one", () => {
  const message = (mediaType: string, filename?: string): UIMessage => ({ id: mediaType, role: "user", parts: [{ type: "file", mediaType, filename, url: "file:///a" }] });
  expect(chatHasImages([message("application/pdf"), message("image/png")])).toBe(true);
  expect(chatHasImages([message("application/octet-stream", "receipt.PNG")])).toBe(true);
  expect(chatHasImages([message("application/octet-stream", "report.xlsx"), message("application/pdf")])).toBe(false);
});

test("the person can continue with a different model, their own included, keeping its settings", () => {
  offer([beam, particle, solar]);
  useSessionModelStore.getState().setModel("chat", beam, null);
  fail("chat", beam, status(503));
  answerFreeModel("chat", solar);
  expect(chatModel("chat")).toBe(solar.modelID);
  expect(consumeComposerAutoSendPayload("chat", "any owner")).not.toBeNull();
  fail("chat", solar, status(503));
  useSessionModelStore.getState().setModel("chat", paid, "high");
  answerFreeModel("chat", paid);
  expect(getSessionModelSelection("chat")).toMatchObject({ model: paid, variant: "high" });
  expect(consumeComposerAutoSendPayload("chat", "any owner")).not.toBeNull();
});

test("saying not now leaves the chat as it was", () => {
  offer([beam, particle]);
  useSessionModelStore.getState().setModel("chat", beam, null);
  fail("chat", beam, status(503));
  answerFreeModel("chat", null);
  expect(chatModel("chat")).toBe(beam.modelID);
  expect(freeModelQuestionOpen("chat")).toBe(false);
  expect(getComposerAutoSendPayload("chat", "any owner")).toBeNull();
});

test("the limit shared by the Kilo models skips all of them", () => {
  offer([luna, beam, particle], ready);
  useSessionModelStore.getState().setModel("chat", beam, null);
  fail("chat", beam, usedUp);
  expect(question("chat")).toMatchObject({ options: [luna], reason: "limit" });
});

test("when every free model is used up the chat stops and says so", () => {
  offer([luna, beam, particle], exhausted);
  useSessionModelStore.getState().setModel("last", beam, null);
  fail("last", beam, usedUp);
  expect(getSessionModelSelection("last")?.model.modelID).toBe(beam.modelID);
  expect(question("last")).toEqual({ previous: beam, options: [], reason: "limit" });
  expect(freeModelQuestionOpen("last")).toBe(false);
  expect(getComposerAutoSendPayload("last", "any owner")).toBeNull();
});

test("a dismissed notice stays dismissed, and a lone free model keeps its own explanation", () => {
  offer([beam, particle], exhausted);
  useSessionModelStore.getState().setModel("last", beam, null);
  fail("last", beam, usedUp);
  answerFreeModel("last", null);
  fail("last", beam, usedUp);
  expect(useFreeModelChain.getState().notices.last).toBeNull();
  offer([luna], exhausted);
  expect(askForFreeModel({ sessionId: "alone", engine, model: luna, failure: { wall: { state: "limit" } }, images: false, onAnswer: () => undefined })).toBe(false);
  expect(useFreeModelChain.getState().notices.alone).toBeUndefined();
});

test("a person's own model is never replaced, nor suggested as the replacement", () => {
  offer([paid, beam]);
  useSessionModelStore.getState().setModel("own", paid, null);
  fail("own", paid, status(429));
  expect(question("own")).toBeUndefined();
  useSessionModelStore.getState().setModel("free", beam, null);
  fail("free", beam, status(503));
  expect(freeModelQuestionOpen("free")).toBe(false);
});

test("a failure from a model the person already left changes nothing", () => {
  offer([beam, particle, solar]);
  useSessionModelStore.getState().setModel("chat", solar, null);
  fail("chat", beam, status(503));
  expect(question("chat")).toBeUndefined();
});

test("an interrupted reply or a chat that is too long does not change the model", () => {
  expect(freeModelStop(beam, { kind: "aborted" })).toBeNull();
  expect(freeModelStop(beam, { kind: "conversation-too-long" })).toBeNull();
  expect(freeModelStop(luna, { wall: { state: "sync" } })).toBeNull();
});

test("the starter model rests until its limit resets, and comes back sooner if it is ready again", () => {
  const stop = freeModelStop(luna, { wall: { state: "limit", resetsAt: new Date(NOW + 86_400_000).toISOString() } }, NOW);
  expect(stop?.until).toBe(NOW + 86_400_000);
  if (!stop) throw new Error("expected a stop");
  const stops = stopFreeModel({}, luna, stop);
  const best = (starter: Parameters<typeof usableFreeModels>[0]["starter"]) => usableFreeModels({ offered: [luna, beam], stops, starter }, NOW + 1_000)[0]?.title;
  expect(best(null)).toBe("Beam 1.0");
  expect(best({ status: ready, checkedAt: NOW - 1 })).toBe("Beam 1.0");
  expect(best({ status: ready, checkedAt: NOW + 500 })).toBe("GPT-6 Luna");
});

test("a new chat starts on the best free model that can answer", () => {
  const start = (input: Partial<Parameters<typeof freeModelForNewChat>[0]>) => freeModelForNewChat({
    configured: luna, allowed: luna, checking: false, offered: [luna, beam, particle], stops: {}, starter: { status: ready, checkedAt: NOW }, ...input }, NOW);
  expect(start({})).toBe(luna);
  expect(start({ allowed: null, starter: { status: exhausted, checkedAt: NOW } })?.modelID).toBe(beam.modelID);
  expect(start({ configured: null, allowed: null, checking: true, starter: null })).toBeNull();
  expect(start({ configured: particle, allowed: particle })).toBe(particle);
  expect(start({ configured: paid, allowed: paid, offered: [paid, luna, beam] })).toBe(paid);
  expect(start({ configured: null, allowed: null, offered: [paid, luna, beam] })).toBeNull();
  expect(start({ configured: null, allowed: null, offered: [beam], starter: null })?.modelID).toBe(beam.modelID);
});

test("without the extra free models, a new chat starts as it always did", () => {
  const start = (configured: typeof luna | null, allowed: typeof luna | null) => freeModelForNewChat({
    configured, allowed, checking: false, offered: [luna], stops: {}, starter: { status: ready, checkedAt: NOW } }, NOW);
  expect(start(luna, luna)).toBe(luna);
  expect(start(luna, null)).toBeNull();
  expect(start(null, null)).toBeNull();
});

test("a new chat explains why it does not start on the starter model", () => {
  const input = { configured: luna, stops: {}, starter: { status: exhausted, checkedAt: NOW } };
  expect(newChatFreeModelNotice({ ...input, chosen: beam })).toEqual({ previous: luna, options: [beam], reason: "limit" });
  expect(newChatFreeModelNotice({ ...input, chosen: luna })).toBeNull();
  expect(newChatFreeModelNotice({ ...input, chosen: paid })).toBeNull();
});

test("a model the free service stopped offering counts as unavailable", () => {
  expect(presentOpencodeSessionError(status(404), undefined, beam).kind).toBe("model-unavailable");
  expect(presentOpencodeSessionError(status(404), undefined, paid).kind).toBe("generic");
  expect(askForFreeModel({ sessionId: "none", engine, model: paid, failure: { kind: "rate-limited" }, images: false, onAnswer: () => undefined })).toBe(false);
  expect(KEYLESS_PROVIDER_ID).toBe(beam.providerID);
});

test("a model the engine keeps retrying is stopped after the second try to ask, but not when the connection is down", async () => {
  offer([beam, particle]);
  const requests: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    requests.push(input instanceof Request ? input.url : input.toString());
    return Response.json(true);
  }, { preconnect: original.preconnect });
  const retry = (message: string, attempt: number) => askAfterFreeModelRetries({ sessionId: "retry", baseUrl: engine, token: "", hasImages: () => false,
    model: { providerId: beam.providerID, modelId: beam.modelID } }, { type: "retry", attempt, message, next: 0 });
  try {
    useSessionModelStore.getState().setModel("retry", beam, null);
    await retry("Provider returned error: temporarily rate-limited upstream", 1);
    await retry("getaddrinfo ENOTFOUND api.kilo.ai", 2);
    expect(freeModelQuestionOpen("retry")).toBe(false);
    await retry("Provider returned error: temporarily rate-limited upstream", 2);
    await retry("Provider returned error: temporarily rate-limited upstream", 3);
  } finally { globalThis.fetch = original; }
  expect(question("retry")?.options).toEqual([particle]);
  expect(requests.filter((url) => url.includes("/session/retry/abort"))).toHaveLength(1);
  expect(getComposerAutoSendPayload("retry", "any owner")).toBeNull();
});
