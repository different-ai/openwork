import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createWorkspaceStore } from "./workspace-store.mjs";

async function isolatedProfile(t) {
  const dir = await mkdtemp(join(tmpdir(), "chat-home-"));
  const config = join(dir, "server.json");
  const options = {
    OPENWORK_DEV_MODE: "1",
    OPENWORK_DEV_SHARED_STATE: "0",
    OPENWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY: "0",
    OPENWORK_DESKTOP_WORKSPACE_STATE_PATH: join(dir, "workspaces.json"),
    OPENWORK_SERVER_TOKEN_STORE_PATH: join(dir, "tokens.json"),
    OPENWORK_SERVER_CONFIG: config,
  };
  for (const [key, value] of Object.entries(options)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    open: () => createWorkspaceStore({ app: { getPath: () => dir } }),
    folder: join(dir, "openwork-dev-data", "home", "OpenWork Chat"),
    config,
  };
}

test("only the first desktop boot identifies a newly created chat home as a fresh install", async t => {
  const { open } = await isolatedProfile(t);
  const store = open();
  await store.bootstrapFirstLaunchWorkspace();
  const [first] = (await store.bootstrapWorkspaces()).workspaces;
  assert.equal(first.chatHome, true);
  assert.equal(first.firstLaunchChatHome, true);
  const restarted = open();
  await restarted.bootstrapFirstLaunchWorkspace();
  const [again] = (await restarted.bootstrapWorkspaces()).workspaces;
  assert.equal(again.id, first.id);
  assert.equal(again.chatHome, true);
  assert.equal(again.firstLaunchChatHome, undefined);
});

for (const profile of ["empty", "existing", "recovered"]) {
  test(`desktop profile (${profile}) is not a fresh chat home`, async t => {
    const { open, folder, config } = await isolatedProfile(t);
    const store = open();
    if (profile === "empty") await store.writeWorkspaceState({ workspaces: [] });
    else await mkdir(folder, { recursive: true });
    if (profile === "recovered") {
      await writeFile(config, JSON.stringify({ workspaces: [{ id: "saved", path: folder }] }));
    }
    await store.bootstrapFirstLaunchWorkspace();
    const { workspaces } = await store.bootstrapWorkspaces();
    assert.equal(workspaces.length, profile === "empty" ? 0 : 1);
    if (profile === "recovered") assert.equal(workspaces[0].id, "saved");
    assert.equal(workspaces[0]?.firstLaunchChatHome, undefined);
    assert.equal(workspaces[0]?.chatHome, undefined);
  });
}
