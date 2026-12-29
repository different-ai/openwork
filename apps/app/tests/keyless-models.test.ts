import { expect, test } from "bun:test";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, FREE_GROUP, modelGroups, modelMakerId, modelStateLabel, nextAvailableModel, nextModelSource, starterModel } from "../src/react-app/domains/models/model-catalog";
import { FREE_MODELS_BEST_FIRST, KEYLESS_PROVIDER_ID } from "../src/app/constants";
import type { ModelOption } from "../src/app/types";
import { t } from "../src/i18n";

const luna: ModelOption = { providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID, title: "GPT-6 Luna", description: "OpenWork Free", isFree: true };
const keyless: ModelOption = { providerID: KEYLESS_PROVIDER_ID, modelID: "maker/writer:free", title: "Writer", description: "Kilo", isFree: true };

test("a free model without a key says what it may do with the chats, before it is chosen", () => {
  expect(modelStateLabel(keyless)).toBe(t("models.keyless_notice"));
  expect(modelStateLabel(luna)).toBeNull();
});

test("the starter model stays first and the free models follow", () => {
  expect(starterModel([keyless, luna])).toBe(luna);
  expect(modelGroups([keyless, luna], [], []).flatMap((group) => group.items)).toEqual([luna, keyless]);
});

test("every free model shares one category, best first, ahead of the connected providers", () => {
  const ranked = FREE_MODELS_BEST_FIRST.map((model): ModelOption => ({ ...keyless, ...model }));
  const paid: ModelOption = { providerID: "openwork", modelID: "gpt-6", title: "GPT-6", description: "OpenWork Models", isFree: false };
  const connected: ModelOption = { providerID: "acme", modelID: "chat", title: "Chat", description: "Acme", isFree: false };
  const groups = modelGroups([connected, keyless, ...ranked.toReversed(), paid], [], []);
  expect(groups.map((group) => group.value)).toEqual(["OpenWork Models", FREE_GROUP, "Acme"]);
  expect(groups[1].items.map((model) => model.title)).toEqual([...FREE_MODELS_BEST_FIRST.map((model) => model.title), "Writer"]);
});

test("without keyless models the starter stays with the OpenWork models", () => {
  expect(modelGroups([luna], [], []).map((group) => group.value)).toEqual(["OpenWork Models"]);
});

test("each free model carries the mark of the company that made it", () => {
  expect(FREE_MODELS_BEST_FIRST.map(({ providerID, modelID }) => modelMakerId({ providerID, modelID })))
    .toEqual(["openai", "reflection-ai", "particle-ai", "upstage-ai", "nvidia", "kilo"]);
  expect(modelMakerId({ providerID: "openrouter", modelID: "upstage/solar-mini-4-5-free" })).toBeNull();
});

test("a free model without a key is never chosen on the person's behalf", () => {
  expect(nextAvailableModel([luna, keyless], [], [], luna)).toBeNull();
  expect(nextModelSource([luna, keyless], [], luna)).toBeNull();
  expect(starterModel([keyless])).toBeUndefined();
});
