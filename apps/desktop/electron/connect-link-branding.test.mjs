import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { persistConnectLinkBranding } from "./connect-link-branding.mjs";
import { createWorkspaceStore } from "./workspace-store.mjs";

test("only the Connect handoff can set the enterprise activation API URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-activation-"));
  const previousPath = process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = join(dir, "desktop-bootstrap.json");
  try {
    const store = createWorkspaceStore({ app: { getPath: () => dir }, defaultRequireSignin: true });
    const baseUrl = "https://web.example.com";
    const apiBaseUrl = "https://api.example.com/den";
    const activatedAt = "2026-12-01T00:00:00.000Z";
    const forged = { activatedAt, denBaseUrl: baseUrl, denApiBaseUrl: "https://other.example.com" };
    await store.setDesktopBootstrapConfig({ baseUrl, enterpriseActivation: forged });
    assert.equal(store.readDesktopBootstrapConfigSync().enterpriseActivation, undefined);

    await persistConnectLinkBranding({
      den: { baseUrl, apiBaseUrl },
      brand: { appName: "Test Desktop" },
      requireSignin: true,
    }, {
      persistBootstrap: store.setDesktopBootstrapConfig,
      applyBrandIconUrl: async () => {},
      activatedAt,
    });
    const expected = { activatedAt, denBaseUrl: baseUrl, denApiBaseUrl: apiBaseUrl };
    assert.deepEqual(store.readDesktopBootstrapConfigSync().enterpriseActivation, expected);

    await store.setDesktopBootstrapConfig({ baseUrl, apiBaseUrl: forged.denApiBaseUrl, enterpriseActivation: forged });
    const stored = store.readDesktopBootstrapConfigSync();
    assert.equal(stored.apiBaseUrl, forged.denApiBaseUrl);
    assert.deepEqual(stored.enterpriseActivation, expected);
  } finally {
    if (previousPath === undefined) delete process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
    else process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  }
});
