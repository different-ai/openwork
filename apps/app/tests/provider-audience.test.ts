import { expect, test } from "bun:test";
import { availableProviders } from "../src/react-app/domains/settings/provider-share/provider-choices";

const choices = [
  "openwork",
  "openwork-free",
  "azure",
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "mistral",
  "custom",
  "connected",
].map((id) => ({ id, name: id === "google" ? "Google" : id, connected: id === "connected" }));

test("shortlist and search exclude built-ins and personal connections, not the rest of the catalog", () => {
  const short = availableProviders(choices, "", false);
  expect(short.more).toBe(true);
  expect(short.items.map((item) => item.id)).toEqual(["openai", "anthropic", "google", "openrouter", "mistral"]);
  expect(availableProviders(choices, "", true).items).toHaveLength(7);
  expect(availableProviders(choices, "connected", true).items).toHaveLength(0);
  expect(availableProviders(choices, "openwork", true).items).toHaveLength(0);
  expect(availableProviders(choices, "CUSTOM", false).items[0]?.id).toBe("custom");
  expect(availableProviders(choices, "Gemini", false).items[0]?.id).toBe("google");
});
