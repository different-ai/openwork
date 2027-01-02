import { setTimeout as pause } from "node:timers/promises";
import { allocateFreePort } from "@openwork/cdp";
import { denFetch, signIn, type DenSession } from "@openwork/behaviors";
import { personDefaults, queryDenDatabase, type Den, type Place, type Seed } from "@openwork/env";
import { extensionDigest, extensionRelease } from "@openwork/types/extensions";
import { workspaceResult } from "@openwork/types/extension-workspace";
import { z } from "zod";
import { localRooms } from "../../ee/apps/den-api/realtime/local.mjs";
import { workspaceWindow } from "./infra/workspace-window.ts";
import { workspaceModel } from "./infra/workspace-model.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { buildWorkspaceExample } from "./extension-workspaces.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

const context = z.object({ currentMember: z.object({ id: z.string() }) });

async function verifiedVisitor(den: Den) {
  if (!den.database || den.placement?.kind !== "local") throw new Error("A local test database is required.");
  const account = personDefaults("visitor", { name: "Visiting designer" }, crypto.randomUUID());
  const signup = await denFetch(den.ref, "/api/auth/sign-up/email", { method: "POST", body: JSON.stringify(account) });
  if (!signup.response.ok) {
    const reason = z.object({ code: z.string().regex(/^[A-Z_]{1,64}$/) }).safeParse(signup.body);
    throw new Error("Guest setup failed, HTTP " + signup.response.status + (reason.success ? " " + reason.data.code : ""));
  }
  await queryDenDatabase(den.database.url, "UPDATE user SET email_verified=1 WHERE email=?", [account.email]);
  return signIn(den.ref, account);
}

export async function installWorkspaceExample(seed: Seed, den: Den, org: string, project: string) {
  const built = await buildWorkspaceExample(seed, project);
  const original = extensionRelease.parse(built.release);
  const root = "/v1/org/extensions";
  const editor = den.members.editor;
  if (!editor) throw new Error("The fixture editor is missing.");
  const member = async (person: DenSession) => context.parse((await seed.api(person, "/v1/org")).body).currentMember.id;
  const owner = await member(den.admin);
  const editorId = await member(editor);
  async function install(replace = false) {
    const release = replace ? { ...original, version: "2.0.0" } : original;
    const change = replace ? { expectedRevision: 1, expectedAudienceRevision: 1 }
      : { expectedRevision: 0, audience: { mode: "members", members: [owner, editorId] } };
    const response = await seed.api(den.admin, root, {
      method: "PUT", body: JSON.stringify({ organizationId: org, id: release.id, release, approvedDigest: await extensionDigest(release), ...change }),
    });
    if (!response.response.ok) throw new Error("Cannot install " + project + ", HTTP " + response.response.status);
  }
  await install();
  const workspaceId = crypto.randomUUID();
  const path = root + "/" + original.id + "/1/" + built.digest + "/workspaces";
  async function call(operation: object, read = false) {
    const response = await seed.api(den.admin, path + (read ? "/read" : ""), {
      method: "POST", body: JSON.stringify({ memberId: owner, operation: { workspaceId, ...operation } }),
    });
    if (!response.response.ok) throw new Error("Owner workspace operation failed, HTTP " + response.response.status);
    return workspaceResult.parse(response.body);
  }
  async function snapshot() {
    const read = await call({ op: "sync", present: false }, true);
    if (read.kind !== "sync" || !read.snapshot) throw new Error("No authorized owner snapshot.");
    return read.snapshot;
  }
  const amend = async (operation: object) => call({ revision: (await snapshot()).revision, ...operation });
  const add = (collection: string, data: object, parent?: string[]) =>
    call({ op: "put", collection, id: crypto.randomUUID(), expected: 0, data, parent });
  return {
    call, snapshot, add, amend, email: editor.email, editorId,
    revoke: () => amend({ op: "revoke", memberId: editorId }),
    replace: () => install(true),
  };
}

async function installed(seed: Seed, den: Den, org: string) {
  const meeting = await installWorkspaceExample(seed, den, org, "examples/modules/meetings");
  await meeting.call({ op: "create", name: "Design review" });
  await meeting.add("notes", { text: "The team picked the blue cover." });
  await meeting.amend({ op: "share", email: meeting.email, role: "editor" });
  return meeting;
}

export async function extensionRealtime(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Use a disposable local Den.");
  const resources = new AsyncDisposableStack();
  try {
    const rooms = await localRooms();
    resources.defer(rooms.stop);
    const model = await workspaceModel(resources);
    const secondPort = await allocateFreePort();
    const { den, webPort } = await denForAppWeb(seed, {
      trustedOrigins: ["http://127.0.0.1:" + secondPort], web: true,
      env: { ...rooms.env, ...model.env, DEN_DEPLOYMENT: "cloud", DEN_DASHBOARDS_ENABLED: "true" },
      org: { name: "Design studio", admin: { name: "Maya" }, members: { editor: { name: "Alex" } } },
    });
    const org = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
    const provider = await seed.api(den.admin, "/v1/inference-providers", {
      method: "POST", headers: { "x-openwork-org-id": org },
      body: JSON.stringify({ name: "Notebook fixture", providerId: "openai", modelIds: ["gpt-4o-mini"],
        allMembers: true, credential: { kind: "api_key", secret: crypto.randomUUID() } }),
    });
    if (!provider.response.ok) throw new Error("Cannot grant the synthetic model, HTTP " + provider.response.status);
    const meeting = await installed(seed, den, org);
    const visitor = await verifiedVisitor(den);
    const browser = async (as: "editor" | "admin", port: number) => {
      const { app, workspace } = await signedInAppWeb(seed, {
        den, webPort: port, as, name: "extension-room-" + as, workspacePath: seed.tmpPath(as),
        engine: "v2", headless: true, mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
      });
      return { app, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session" };
    };
    const owner = await browser("admin", webPort);
    const editor = await browser("editor", secondPort);
    const guest = await seed.web({ den, signedInAs: visitor, headless: true, startPath: "/shared-app",
      viewport: { width: 390, height: 780, deviceScaleFactor: 1 } });
    await editor.app.client.send("Network.enable");
    async function readCount() {
      const log = await den.apiLog();
      return log.split("\n").filter(line => line.includes("/workspaces/read") && line.includes("http_route")).length;
    }
    let initialWakes = 0;
    const restores = () => rooms.samples.filter(sample => sample.event === "wake" && (sample.restored ?? 0) >= 2).length;
    let grant = "";
    return {
      app: owner.app, home: owner.home, editor: editor.app, editorHome: editor.home, guest,
      model: { hold: model.hold, finish: model.finish, observations: model.observations },
      async quiet() {
        await pause(1200);
        const before = await readCount();
        if (!before) throw new Error("Missing Den request accounting.");
        initialWakes = restores();
        const events = rooms.samples.length;
        // A measured quiet interval longer than the local runtime's eviction threshold.
        await pause(13_000);
        return { reads: await readCount() - before, events: rooms.samples.length - events };
      },
      wakes: () => restores() - initialWakes,
      connected: (count = 2) => rooms.samples.some(sample => sample.event === "connected" && (sample.count ?? 0) >= count),
      openWindow: () => workspaceWindow(owner.app),
      async network(offline: boolean) {
        await editor.app.client.send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      },
      async restrict() {
        const note = (await meeting.snapshot()).rows.find(row => row.data.text === "Share this summary.");
        if (!note) throw new Error("Expected a shareable note.");
        await meeting.amend({ op: "grant", email: meeting.email, resources: [
          { path: ["data", "notes", note.id], access: "viewer" }, { path: ["conversation"], access: "viewer" },
          { path: ["data", "tasks"], access: "viewer" },
        ] });
      },
      async invite() {
        const note = (await meeting.snapshot()).rows.find(row => row.data.text === "Share this summary.");
        if (!note) throw new Error("Expected the public note.");
        await meeting.amend({ op: "inviteApp", email: visitor.email, expiresIn: "1d",
          resources: [{ path: ["data", "notes", note.id], access: "viewer" }] });
        const link = (await meeting.snapshot()).guests[0];
        if (!link) throw new Error("Expected a guest invitation.");
        grant = link.id;
        return den.ref.webUrl + "/shared-app?id=" + link.id;
      },
      withdraw: () => meeting.amend({ op: "withdraw", id: grant }),
      revoke: meeting.revoke, replace: meeting.replace,
      async [Symbol.asyncDispose]() { await resources.disposeAsync(); },
    };
  } catch (error) { await resources.disposeAsync(); throw error; }
}

export async function extensionRealtimeDesktop(seed: Seed, { place }: { place: Place }) {
  if (place.kind !== "local" || process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("Use a disposable local Den.");
  let rooms = await localRooms();
  try {
    const den = await seed.den({
      env: { ...rooms.env, DEN_DEPLOYMENT: "cloud", DEN_DASHBOARDS_ENABLED: "true" },
      org: { name: "Desktop studio", members: { editor: { name: "Alex" } } },
    });
    const org = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
    const meeting = await installed(seed, den, org);
    // Installed workspace pages are available directly from the signed-in sidebar.
    const app = await seed.desktop({ den, as: "editor", workspace: false });
    return {
      app,
      joined: () => rooms.samples.some(sample => sample.event === "connected"),
      change: (text: string) => meeting.add("notes", { text }),
      async interrupt(text: string) {
        const { key, origin } = rooms;
        await rooms.stop();
        await meeting.add("notes", { text });
        rooms = await localRooms({ key, port: Number(new URL(origin).port) });
      },
      count: async (text: string) => (await meeting.snapshot()).rows.filter(row => row.data.text === text).length,
      revoke: meeting.revoke,
      async [Symbol.asyncDispose]() { await rooms.stop(); },
    };
  } catch (error) { await rooms.stop(); throw error; }
}
