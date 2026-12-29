import { expect, test } from "bun:test";
import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import { checkDesktopAppRestriction, type DesktopAppRestrictionChecker } from "../src/app/cloud/desktop-app-restrictions";
import { DEFAULT_MODEL } from "../src/app/constants";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID } from "../src/react-app/domains/models/model-catalog";
import { computeModelAvailability } from "../src/react-app/domains/session/surface/model-availability";
import { assertEngineHasModel } from "../src/react-app/shell/engine-model-check";
import { providerListFromConnected } from "../src/react-app/infra/provider-list-query";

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

function check(model: { providerID: string; modelID: string }, reads: (() => Promise<ProviderListResponse>)[], knownModels: ProviderListResponse | undefined = none) {
  let count = 0;
  const result = assertEngineHasModel({
    model, checkRestriction, knownModels, assertCurrent: () => {}, confirmMs: 1, timeoutMs: 20,
    readModels: () => {
      count++;
      const read = reads.shift();
      if (!read) throw new Error("Unexpected extra read");
      return read();
    },
  });
  return { result, reads: () => count };
}

for (const [name, workspaceReady, loading] of [["before a workspace exists", false, true], ["while the route refreshes", true, true]] as const) {
  test(`the retired built-in default is refused ${name}, when the composer cannot judge it yet`, async () => {
    expect(computeModelAvailability(DEFAULT_MODEL, {
      workspaceReady, loading, signedIn: true, cloudProviderSyncReady: false, openWorkModelsSyncing: false, restrictToCloud: false,
      checkRestriction, cloudProviderList: null, providerList: none,
    })).toEqual({ status: "pending" });
    const { result, reads } = check(DEFAULT_MODEL, []);
    await expect(result).rejects.toThrow("ProviderModelNotFoundError");
    expect(reads()).toBe(0);
  });
}

test("a model the running engine lacks twice is refused", async () => {
  const { result, reads } = check(local, [async () => none, async () => none]);
  await expect(result).rejects.toThrow("ProviderModelNotFoundError");
  expect(reads()).toBe(2);
});

test("a listed custom or local model sends without asking the engine or waiting", async () => {
  const { result, reads } = check(local, [], listing(local));
  let settled = false;
  void result.then(() => { settled = true; });
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(true);
  expect(reads()).toBe(0);
});

test("a send does not wait for a model list that has not loaded", async () => {
  await assertEngineHasModel({ model: local, checkRestriction, knownModels: undefined,
    readModels: () => { throw new Error("Unexpected read"); }, assertCurrent: () => {} });
});

test("a model added since the last list sends after one read", async () => {
  const { result, reads } = check(local, [async () => listing(local)]);
  await result;
  expect(reads()).toBe(1);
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
    model: local, checkRestriction, knownModels: none, confirmMs: 1,
    readModels: async () => { current = false; return none; },
    assertCurrent: () => { if (!current) throw new Error("Send cancelled by Stop."); },
  })).rejects.toThrow("Send cancelled by Stop.");
});
