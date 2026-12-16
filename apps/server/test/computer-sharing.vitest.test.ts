import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { computerSharingStateSchema, DEFAULT_COMPUTER_SHARING_SETTINGS } from "@openwork/types/computer-sharing";
import { RUNNER_ACCESS_CAPABILITY_RECHECK_MS } from "../src/computers/incoming-runner.js";
import { createComputerSharing } from "../src/computers/sharing.js";
import { incomingFolderGrant, readComputerSharingSettings, validateComputerSharingSettings } from "../src/computers/sharing-settings.js";
import { getRunnerCredential } from "../src/computers/runner-credential.js";
import { registerComputerSharingRoutes } from "../src/routes/computer-sharing.js";
import type { Route } from "../src/routes/registry.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import * as sandboxPreparation from "../src/sandbox-preparation.js";
import { serve } from "../src/serve-node.js";
import { startServer } from "../src/server.js";
import { TokenService } from "../src/tokens.js";
import { computersFixture } from "./fixtures/computers.js";

const credential = { baseUrl: "http://127.0.0.1:1", token: "test-computer-runner" };
const body = (...paths: string[]) => ({ enabled: true, folders: paths.map(path => ({ path, access: "read" })), sources: [{ kind: "workbot" }] });
const noRunner = async () => { throw new Error("Not connected"); };

test("validates existing canonical directories, rejects aliases of protected paths and overlapping shares, and persists canonical settings only", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-sharing-")));
  const config = computersFixture(root);
  const path = join(root, "shared");
  const child = join(path, "child");
  const alias = join(root, "alias");
  const issues = createComputerSharing(config, { fetch: noRunner });
  try {
    await mkdir(child, { recursive: true });
    await mkdir(join(root, "runtime", "nested"), { recursive: true });
    await symlink(path, alias);
    await writeFile(join(root, "file"), "fixture");
    expect(await readComputerSharingSettings(config)).toEqual(DEFAULT_COMPUTER_SHARING_SETTINGS);
    await expect(validateComputerSharingSettings(config, body("/"))).rejects.toThrow();
    await expect(validateComputerSharingSettings(config, body(homedir()))).rejects.toThrow("not the home folder itself");
    await expect(validateComputerSharingSettings(config, body(join(root, "file")))).rejects.toThrow("Choose a folder that exists");
    await expect(validateComputerSharingSettings(config, body(join(root, "missing")))).rejects.toThrow("Choose a folder that exists");
    for (const protectedPath of [root, join(root, "runtime", "nested")]) {
      await expect(validateComputerSharingSettings(config, body(protectedPath))).rejects.toThrow("overlap OpenWork's own storage");
    }
    await expect(validateComputerSharingSettings(config, body(path, child))).rejects.toThrow("can't overlap");
    await expect(validateComputerSharingSettings(config, body(alias, path))).rejects.toThrow("can't overlap");
    expect((await issues.updateSettings(body(alias))).settings).toEqual(body(path));
    expect(await readComputerSharingSettings({ ...config })).toEqual(body(path));
  } finally { await issues.close(); await rm(root, { recursive: true, force: true }); }
});

test("reserves /shared and its descendants for verified Cloud chats without removing a legacy folder", () => {
  for (const path of ["/shared", "/shared/reference"]) {
    const folders = [{ path, access: "read" }] as const;
    expect(incomingFolderGrant([...folders], true)).toBeNull();
    expect(incomingFolderGrant([...folders], false)).toEqual({ folders: [path], writableFolders: [] });
  }
  expect(incomingFolderGrant([{ path: "/shared-reference", access: "read" }], true)).toEqual({
    folders: ["/shared", "/shared-reference"], writableFolders: ["/shared"],
  });
});

test("reports exact grants, rechecks a capability refusal slowly until the credential changes, and exposes policy, Den access, and feature-off states", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-sharing-den-")));
  const folder = join(root, "notes");
  await mkdir(folder);
  let allowed = true;
  let den: "capability" | "on" | "off" = "capability";
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const posts: unknown[] = [];
  let refusedReports = 0;
  const waits: number[] = [];
  const revokedAt = new Date(now).toISOString();
  const service = createComputerSharing(computersFixture(root), {
    platform: async () => {}, signedIn: () => true, allowed: async () => allowed,
    pause: (ms, signal) => { waits.push(ms); return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); },
    async fetch(input, init) {
      if (den === "capability" && init?.method === "PUT") refusedReports++;
      if (den === "capability") return Response.json({ error: "runner_capability_required" }, { status: 403 });
      if (den === "off") return Response.json({ error: "feature_disabled" }, { status: 404 });
      if (input.includes("/commands")) return Response.json({ items: [] });
      if (init?.method === "PUT" && typeof init.body === "string") { posts.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
      return Response.json({ organizationAllows: true, choice: "off", grants: [{ source: { kind: "workbot" }, folders: [], writableFolders: [], revokedAt }] });
    },
  });
  try {
    expect((await service.state()).availability).toMatchObject({ reason: "signed_out" });
    service.updateCredential(credential);
    expect(await service.state()).toMatchObject({ availability: { state: "available" }, sync: "pending", organizationAllows: null });
    await vi.waitFor(() => expect(waits).toEqual([RUNNER_ACCESS_CAPABILITY_RECHECK_MS]));
    expect(RUNNER_ACCESS_CAPABILITY_RECHECK_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(refusedReports).toBe(1);
    den = "on";
    service.updateCredential({ ...credential, token: "test-computer-runner-with-sandbox" });
    await vi.waitFor(() => expect(posts).toContainEqual({ choice: "off", grants: [] }));
    const settings = { ...body(folder), folders: [{ path: folder, access: "edit" }] };
    await service.updateSettings(settings);
    await vi.waitFor(async () => expect(await service.state()).toMatchObject({ sync: "synced", organizationAllows: true, revokedSources: [{ source: { kind: "workbot" }, revokedAt }] }));
    expect(posts).toContainEqual({ choice: "allow", grants: [{ source: { kind: "workbot" }, folders: [folder], writableFolders: [folder] }] });
    allowed = false;
    expect((await service.state()).availability).toMatchObject({ reason: "organization_policy" });
    allowed = true;
    den = "off";
    now += 15_001;
    expect(await service.state()).toMatchObject({ availability: { reason: "feature_off" }, organizationAllows: null });
  } finally { clock.mockRestore(); await service.close(); await rm(root, { recursive: true, force: true }); }
});

test.each(["unsupported_platform", "virtualization_unavailable"])("exposes %s before advertising sandbox capability", async code => {
  const root = await mkdtemp(join(tmpdir(), "computer-sharing-platform-"));
  const service = createComputerSharing(computersFixture(root), { platform: async () => {
    if (code === "unsupported_platform" || code === "virtualization_unavailable") throw new sandboxPreparation.SandboxPreparationError({ code, message: "Fixture", action: null, retryable: false });
  } });
  try { expect((await service.state()).availability).toMatchObject({ state: "unavailable", reason: code }); }
  finally { await service.close(); await rm(root, { recursive: true, force: true }); }
});

test("sharing and runner routes require owner or host auth; runner credential never appears in their responses", async () => {
  const root = await mkdtemp(join(tmpdir(), "computer-sharing-routes-"));
  const config = computersFixture(root);
  const tokens = new TokenService(config);
  const collaborator = await tokens.create("collaborator");
  const ownerToken = await tokens.create("owner");
  const platform = vi.spyOn(sandboxPreparation, "checkSandboxPlatform").mockResolvedValue(undefined);
  const registered: Route[] = [];
  registerComputerSharingRoutes(registered, config);
  expect(registered.map(route => route.auth)).toEqual(["host", "host", "host", "host", "host"]);
  const denRequests: string[] = [];
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const { pathname } = new URL(request.url);
    denRequests.push(`${request.method} ${pathname}`);
    if (pathname === "/api/den/v1/me/desktop-config") return Response.json({
      agentPermissions: { rules: [] },
      computerSharingIdentity: { organizationId: "fixture-org", memberId: "fixture-member", principalId: "fixture-user" },
    });
    if (pathname === "/api/den/v1/computer-runners/access") return request.method === "PUT"
      ? Response.json({ ok: true }) : Response.json({ organizationAllows: true, choice: "off", grants: [] });
    return new Response(null, { status: 404 });
  } });
  const denBaseUrl = `http://127.0.0.1:${den.port}/api/den`;
  const policy = managedDesktopPolicy(config, { sandboxFreshnessMs: 0 });
  const server = await startServer(config, { deferManagedEngineStartup: true });
  const request = (method: string, path: string, headers: Record<string, string>, value?: unknown) => fetch(`http://127.0.0.1:${server.port}/computers/${path}`, {
    method, headers: { ...headers, "content-type": "application/json" }, ...(value ? { body: JSON.stringify(value) } : {}),
  });
  const owner = { Authorization: `Bearer ${ownerToken.token}` };
  const host = { "x-openwork-host-token": config.hostToken };
  try {
    const payload = { v: 2, o: "fixture-org", m: "fixture-member", r: "fixture-runner", a: denBaseUrl, e: Date.now() + 60_000 };
    const runner = { token: `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.fixture`, baseUrl: denBaseUrl };
    const denied = { Authorization: `Bearer ${collaborator.token}` };
    expect((await request("GET", "sharing", denied)).status).toBe(401);
    expect((await request("GET", "sharing/availability", denied)).status).toBe(401);
    expect((await request("PUT", "sharing", denied, body())).status).toBe(401);
    expect((await request("PUT", "runner", denied, runner)).status).toBe(401);
    expect(getRunnerCredential(config)).toBeNull();
    const response = await request("GET", "sharing", owner);
    expect(response.status).toBe(200);
    expect(computerSharingStateSchema.parse(await response.json()).settings).toEqual(DEFAULT_COMPUTER_SHARING_SETTINGS);
    expect((await request("PUT", "sharing", owner, DEFAULT_COMPUTER_SHARING_SETTINGS)).status).toBe(200);
    await policy.setSession({ baseUrl: denBaseUrl, token: "fixture-member", orgId: "fixture-org" });
    await policy.current();
    const put = await request("PUT", "runner", host, { ...runner, baseUrl: `${denBaseUrl}/` });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ ok: true });
    expect((await request("DELETE", "runner", denied)).status).toBe(401);
    expect(getRunnerCredential(config)).toEqual(runner);
    await vi.waitFor(async () => {
      const sharing = await request("GET", "sharing", owner);
      expect(computerSharingStateSchema.parse(await sharing.json())).toMatchObject({
        sync: "synced", organizationAllows: true,
        cloudChatScope: { organizationId: "fixture-org", principalId: "fixture-user", baseUrl: denBaseUrl },
      });
    });
    const before = [...denRequests];
    const availability = await request("GET", "sharing/availability", owner);
    expect(availability.status).toBe(200);
    expect(await availability.json()).toEqual({ availability: { state: "available" } });
    expect(denRequests).toEqual(before);
    expect((await request("DELETE", "runner", host)).status).toBe(200);
    expect(getRunnerCredential(config)).toBeNull();
  } finally { await server.stop(); await den.stop(); platform.mockRestore(); await rm(root, { recursive: true, force: true }); }
});
