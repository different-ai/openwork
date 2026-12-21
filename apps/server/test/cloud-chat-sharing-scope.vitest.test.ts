import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { CLOUD_CHAT_SOURCE_ID, computerAccessReportSchema } from "@openwork/types/den/computers";
import { createComputerSharing } from "../src/computers/sharing.js";
import { computersFixture } from "./fixtures/computers.js";

vi.mock("../src/workspace-kv-store.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/workspace-kv-store.js")>(),
  createWorkspaceKvStore: () => {
    const values = new Map<string, unknown>();
    return {
      get: async (_config: unknown, key: string) => values.get(key),
      set: async (_config: unknown, key: string, value: unknown) => { values.set(key, value); },
    };
  },
}));

const cloud = { kind: "computer", id: CLOUD_CHAT_SOURCE_ID };
const workbot = { kind: "workbot" };
const desktop = { kind: "computer", id: "existing-computer" };
const settings = { enabled: true, folders: [], sources: [workbot, desktop] };
const requested = { ...settings, sources: [...settings.sources, cloud] };
const oldRevocation = { source: cloud, folders: [], writableFolders: [], revokedAt: "2026-12-14T12:00:00.000Z" };
const original = { a: "https://den.example.test/api/den", o: "org-one", m: "member-one", r: "runner-one" };
function credential(scope: typeof original, delta = 60_000) {
  const payload = Buffer.from(JSON.stringify({ v: 2, ...scope, e: Date.now() + delta })).toString("base64url");
  return { baseUrl: scope.a, token: `${payload}.fixture-signature` };
}

test("only the verified origin, org, member and runner that opted in can see or report Cloud chats", async () => {
  let signedIn = true;
  let active = original;
  let accessVerified = true;
  const reports: unknown[] = [];
  const root = await realpath(await mkdtemp(join(tmpdir(), "cloud-sharing-scope-")));
  const service = createComputerSharing(computersFixture(root), {
    signedIn: () => signedIn, platform: async () => {}, allowed: async () => true,
    verifyMember: async (a, o, m) => {
      const verified = active;
      return a === verified.a && o === verified.o && m === verified.m ? { principalId: "test-user", current: () => active === verified } : null;
    },
    async fetch(input, init) {
      if (input.includes("/commands")) return Response.json({ items: [] });
      if (init?.method === "PUT" && typeof init.body === "string") {
        reports.push(JSON.parse(init.body));
        return Response.json({ ok: true });
      }
      return accessVerified ? Response.json({ organizationAllows: true, choice: "allow", grants: [oldRevocation] }) : new Response(null, { status: 503 });
    },
  });
  async function checkReport(includeCloud: boolean, shared: { path: string; access: string }[] = []) {
    const folders = shared.map(({ path }) => path);
    const writableFolders = shared.filter(({ access }) => access === "edit").map(({ path }) => path);
    const grants = (includeCloud ? requested.sources : settings.sources).map(source => source === cloud
      ? { source, folders: ["/shared", ...folders], writableFolders: ["/shared", ...writableFolders] }
      : { source, folders, writableFolders });
    await vi.waitFor(() => expect(reports.at(-1)).toEqual({ choice: "allow", grants }));
    expect(computerAccessReportSchema.safeParse(reports.at(-1)).success).toBe(true);
  }
  try {
    await service.updateSettings(requested);
    expect((await service.state()).settings).toEqual(settings);
    service.updateCredential(credential(original));
    const { cloudChatScope } = await service.state();
    if (!cloudChatScope) throw new Error("Missing verified scope");
    await service.updateSettings({ ...requested, cloudChatScope: cloudChatScope.key });
    expect(await service.state()).toMatchObject({ cloudChatScope, settings: requested });
    await checkReport(true);

    for (const other of [{ ...original, m: "member-two" }, { ...original, o: "org-two" }, { ...original, a: "https://other.example.test/api/den" }, { ...original, r: "runner-two" }]) {
      active = other;
      if (other.r === original.r) expect((await service.state()).cloudChatScope).toBeUndefined();
      service.updateCredential(credential(other));
      expect(await service.state()).toMatchObject({ settings, revokedSources: [] });
      await checkReport(false);
      await expect(service.updateSettings({ ...requested, cloudChatScope: cloudChatScope.key })).rejects.toThrow("signed-in computer changed");
    }
    active = original;
    accessVerified = false;
    service.updateCredential(credential(original, 80_000));
    expect(await service.state()).toMatchObject({ settings, revokedSources: [] });
    await checkReport(false);

    accessVerified = true;
    service.updateCredential(credential(original, 90_000));
    expect(await service.state()).toMatchObject({ cloudChatScope, settings: requested });
    await checkReport(true);
    await service.updateSettings(settings);
    expect((await service.state()).settings).toEqual(requested);
    signedIn = false;
    expect(await service.state()).toMatchObject({ settings, revokedSources: [] });
    signedIn = true;
    await service.updateSettings({ ...settings, cloudChatScope: cloudChatScope.key });
    expect((await service.state()).settings).toEqual(settings);
    await checkReport(false);

    const folders = await Promise.all(Array.from({ length: 32 }, async (_, index) => {
      const path = join(root, `folder-${index}`);
      await mkdir(path);
      return { path, access: "edit" };
    }));
    await service.updateSettings({ ...requested, folders, cloudChatScope: cloudChatScope.key });
    await checkReport(true, folders);
    const reordered = [...folders].reverse().map((folder, index) => index === 0 ? { ...folder, access: "read" } : folder);
    await service.updateSettings({ ...requested, folders: reordered, cloudChatScope: cloudChatScope.key });
    await checkReport(true, reordered);
    active = { ...original, m: "member-two" };
    service.updateCredential(credential(active));
    const other = (await service.state()).cloudChatScope;
    if (!other) throw new Error("Missing second verified scope");
    await service.updateSettings({ ...requested, folders, cloudChatScope: other.key });
    await checkReport(true, folders);
    active = original;
    service.updateCredential(credential(active, 100_000));
    expect((await service.state()).settings.sources).toEqual(settings.sources);
    await checkReport(false, folders);
    await service.updateSettings({ ...requested, folders: [], cloudChatScope: cloudChatScope.key });
    await checkReport(true);
  } finally { await service.close(); await rm(root, { recursive: true, force: true }); }
});
