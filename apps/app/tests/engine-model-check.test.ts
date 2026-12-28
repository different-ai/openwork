import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import { checkDesktopAppRestriction, type DesktopAppRestrictionChecker } from "../src/app/cloud/desktop-app-restrictions";
import { DEFAULT_MODEL } from "../src/app/constants";
import { createClient } from "../src/app/lib/opencode";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID } from "../src/react-app/domains/models/model-catalog";
import { computeModelAvailability } from "../src/react-app/domains/session/surface/model-availability";
import { assertEngineHasModel, ENGINE_MODEL_LIST_MAX_AGE_MS } from "../src/react-app/shell/engine-model-check";
import { ensureProviderListQuery, providerListFromConnected, providerListQueryKey } from "../src/react-app/infra/provider-list-query";

const checkRestriction: DesktopAppRestrictionChecker = ({ restriction }) => checkDesktopAppRestriction({ config: null, restriction });
const local = { providerID: "my-local-server", modelID: "qwen" };
const none = providerListFromConnected({ providers: [], default: {} });
const listing = (model: { providerID: string; modelID: string }): ProviderListResponse => providerListFromConnected({
  providers: [{ id: model.providerID, name: "Local", source: "config", env: [], options: {}, models: { [model.modelID]: {
    id: model.modelID, providerID: model.providerID, name: model.modelID, api: { id: model.modelID, url: "", npm: "" },
    capabilities: { temperature: false, reasoning: false, attachment: false, toolcall: true, interleaved: false,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false } },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } }, limit: { context: 1, output: 1 },
    status: "active", options: {}, headers: {}, release_date: "",
  } } }], default: {},
});

function check(model: { providerID: string; modelID: string }, reads: (() => Promise<ProviderListResponse>)[]) {
  const forced: boolean[] = [];
  const result = assertEngineHasModel({
    model, checkRestriction, assertCurrent: () => {}, confirmMs: 1, timeoutMs: 20,
    readModels: ({ force }) => {
      forced.push(force);
      const read = reads.shift();
      if (!read) throw new Error("Unexpected extra read");
      return read();
    },
  });
  return { result, forced };
}

for (const [name, workspaceReady, loading] of [["before a workspace exists", false, true], ["while the route refreshes", true, true]] as const) {
  test(`the retired built-in default is refused ${name}, when the composer cannot judge it yet`, async () => {
    expect(computeModelAvailability(DEFAULT_MODEL, {
      workspaceReady, loading, signedIn: true, cloudProviderSyncReady: false, openWorkModelsSyncing: false, restrictToCloud: false,
      checkRestriction, cloudProviderList: null, providerList: none,
    })).toEqual({ status: "pending" });
    const { result, forced } = check(DEFAULT_MODEL, []);
    await expect(result).rejects.toThrow("ProviderModelNotFoundError");
    expect(forced).toEqual([]);
  });
}

test("a model the running engine lacks twice is refused", async () => {
  const { result, forced } = check(local, [async () => none, async () => none]);
  await expect(result).rejects.toThrow("ProviderModelNotFoundError");
  expect(forced).toEqual([false, true]);
});

test("a listed custom or local model sends after one read", async () => {
  const { result, forced } = check(local, [async () => listing(local)]);
  await result;
  expect(forced).toEqual([false]);
});

test("a model that appears on the second read sends", async () => {
  await check(local, [async () => none, async () => listing(local)]).result;
});

test("a failed or hanging model list never blocks the send", async () => {
  await check(local, [async () => { throw new Error("offline"); }]).result;
  await check(local, [() => new Promise(() => {})]).result;
  await check(local, [async () => none, async () => { throw new Error("offline"); }]).result;
});

test("OpenWork Free and organization models keep their own checks", async () => {
  for (const model of [{ providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID }, { providerID: "ipr_gateway", modelID: "gwm_opus" }]) {
    await check(model, []).result;
  }
});

test("a send cancelled during the check stops without reporting a missing model", async () => {
  let current = true;
  await expect(assertEngineHasModel({
    model: local, checkRestriction, confirmMs: 1,
    readModels: async () => { current = false; return none; },
    assertCurrent: () => { if (!current) throw new Error("Send cancelled by Stop."); },
  })).rejects.toThrow("Send cancelled by Stop.");
});

test("a list older than the send-time limit is read again from the engine", async () => {
  let reads = 0;
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => { reads++; return Response.json({ providers: [], default: {} }); }, { preconnect: original.preconnect });
  try {
    const queries = new QueryClient();
    const input = { client: createClient("http://127.0.0.1:1/opencode"), baseUrl: "http://127.0.0.1:1/opencode", directory: "/fixture" };
    const age = (ms: number) => queries.setQueryData(providerListQueryKey(input), listing(local), { updatedAt: Date.now() - ms });
    age(ENGINE_MODEL_LIST_MAX_AGE_MS / 2);
    expect(await ensureProviderListQuery(queries, { ...input, maxAgeMs: ENGINE_MODEL_LIST_MAX_AGE_MS })).toEqual(listing(local));
    expect(reads).toBe(0);
    age(ENGINE_MODEL_LIST_MAX_AGE_MS * 2);
    expect((await ensureProviderListQuery(queries, { ...input, maxAgeMs: ENGINE_MODEL_LIST_MAX_AGE_MS })).connected).toEqual([]);
    expect(reads).toBe(1);
  } finally {
    globalThis.fetch = original;
  }
});
