import { expect, spyOn, test } from "bun:test";
import { createDenClient } from "../src/app/lib/den";
import { denProviderAccessUrl } from "../src/app/lib/den-dashboard-links";

const baseUrl = "https://den.example.test";
const client = () => createDenClient({ baseUrl, apiBaseUrl: baseUrl, token: "fixture" });

test("test only sends a model and credential to the current organization's test route", async () => {
  const request = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ ok: true, status: 200, model: "small" }));
  try {
    await client().testTeamProvider("org-a", "openai", "small", "synthetic");
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe(`${baseUrl}/v1/inference-providers/test-connection`);
    expect(new Headers(init?.headers).get("x-openwork-org-id")).toBe("org-a");
    expect(JSON.parse(String(init?.body))).toEqual({ providerId: "openai", model: "small", credential: { kind: "api_key", secret: "synthetic" } });
  } finally { request.mockRestore(); }
});

test("an unsuccessful, malformed, or mismatched result never passes, even on HTTP 200", async () => {
  for (const result of [null, { ok: true, model: "small" }, { ok: true, model: "other", status: 200 },
    { ok: true, model: "small", status: 401 }, { ok: false, model: "small", status: 401, message: "untrusted upstream text" }]) {
    const request = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(result));
    try {
      await expect(client().testTeamProvider("org-a", "openai", "small", "synthetic")).rejects.toThrow("The provider test did not succeed.");
    } finally { request.mockRestore(); }
  }
});

test("only compatible text models are offered, newest first", async () => {
  const request = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ provider: {
    id: "fixture", config: { npm: "test-sdk" }, models: [
      { id: "old", name: "Old", config: { release_date: "2025-01" } },
      { id: "image", config: { type: "image" } },
      { id: "retired", config: { status: "deprecated" } },
      { id: "other", config: { npm: "other-sdk" } },
      { id: "new", name: "New", config: { type: "chat", release_date: "2026-01" } },
    ],
  } }));
  try {
    expect(await client().providerTestModels("org-a", "fixture")).toEqual([{ id: "new", name: "New" }, { id: "old", name: "Old" }]);
  } finally { request.mockRestore(); }
});

test("saving selected teams and people uses exact grants and cannot silently expand an empty model list", async () => {
  const request = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ inferenceProvider: { id: "ipr_example" } }));
  const provider = { id: "fixture", name: "Example" };
  const access = { allMembers: false, memberIds: ["member-a"], teamIds: ["team-b"], modelIds: ["one", "two"] };
  try {
    await expect(client().addTeamProvider("org-a", provider, "synthetic", { ...access, modelIds: [] })).rejects.toThrow();
    await expect(client().addTeamProvider("org-a", provider, "synthetic", { ...access, teamIds: [], memberIds: [] })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await client().addTeamProvider("org-a", provider, "synthetic", access);
    const body = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject(access);
    expect(body).not.toHaveProperty("shareFromDevice");
    await client().addTeamProvider("org-a", provider, "synthetic", { ...access, allMembers: true, modelIds: "all" });
    const everyone = JSON.parse(String(request.mock.calls[1]?.[1]?.body));
    expect(everyone).toMatchObject({ allMembers: true, modelIds: [], shareFromDevice: true });
    expect(everyone).not.toHaveProperty("teamIds");
    expect(everyone).not.toHaveProperty("memberIds");
  } finally { request.mockRestore(); }
});

test("Manage access points to the new provider's editor on this Den deployment", () => {
  expect(denProviderAccessUrl(baseUrl, "ipr_example")).toBe(`${baseUrl}/dashboard/ai-gateway/providers/ipr_example`);
});
