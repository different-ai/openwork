import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { DenMcpToken } from "../src/app/lib/den";
import type {
  OpenworkCloudMcpHealth,
  OpenworkCloudMcpProviderModelContext,
} from "../src/app/lib/openwork-server";
import {
  __setCloudMcpUserStateStorageForTest,
  readCloudMcpSyncMarker,
  writeCloudMcpSyncMarker,
} from "../src/react-app/domains/connections/cloud-mcp-user-state";
import {
  assessCloudMcpSubmissionReadiness,
  ensureCloudMcpSubmissionReadiness,
} from "../src/react-app/domains/connections/cloud-mcp-submit-readiness";
import { checkCloudMcpSubmissionHealth } from "../src/react-app/domains/connections/use-cloud-mcp-submit-readiness";
import {
  CLOUD_MCP_REAL_PROBE_INTERVAL_MS,
  CLOUD_MCP_REFRESH_MARGIN_MS,
  SESSION_MCP_FOCUS_THROTTLE_MS,
  jitterCloudMcpRetryDelay,
  shouldProbeCloudMcpHealth,
  shouldRunFocusMcpMaintenance,
  syncCloudControlMcpInBackground,
} from "../src/react-app/domains/connections/use-session-mcp-maintenance";

const scope = {
  denBaseUrl: "https://den.example.test",
  serverBaseUrl: "http://127.0.0.1:8787",
  orgId: "org-1",
  workspaceId: "workspace-1",
};

const providerModel: OpenworkCloudMcpProviderModelContext = {
  provider: "openwork",
  model: "auto",
};

function makeHealth(overrides?: {
  usable?: boolean;
  engineStatus?: OpenworkCloudMcpHealth["engine"]["status"];
  directChecked?: boolean;
  expiresAt?: string;
  firstFailure?: OpenworkCloudMcpHealth["firstFailure"];
}): OpenworkCloudMcpHealth {
  const usable = overrides?.usable ?? true;
  const engineStatus = overrides?.engineStatus ?? (usable ? "connected" : "failed");
  const directChecked = overrides?.directChecked ?? false;
  return {
    schemaVersion: 1,
    phase: usable ? "ready" : "failed",
    usable,
    usableByCurrentModel: usable ? true : false,
    connectCatalogEnabled: true,
    appHostAuthorizationReady: true,
    workspace: { id: scope.workspaceId, type: "local", directory: "/tmp/ws", path: "/tmp/ws" },
    desired: {
      present: true,
      name: "openwork-cloud",
      revision: "rev-1",
      config: { enabled: true },
      token: {
        present: true,
        metadata: {
          organizationId: scope.orgId,
          ...(overrides?.expiresAt ? { expiresAt: overrides.expiresAt } : {}),
        },
      },
      org: { id: scope.orgId },
    },
    delivery: {
      state: usable ? "ready" : "failed",
      desiredRevision: "rev-1",
      appliedRevision: usable ? "rev-1" : null,
      updatedAt: null,
      appliedAt: null,
      lastAttemptAt: null,
    },
    engine: { status: engineStatus },
    tools: {
      expected: ["openwork-cloud_search_capabilities", "openwork-cloud_execute_capability"],
      present: usable ? ["openwork-cloud_search_capabilities", "openwork-cloud_execute_capability"] : [],
      missing: usable ? [] : ["openwork-cloud_search_capabilities", "openwork-cloud_execute_capability"],
      direct: {
        checked: directChecked,
        source: "mcp_tools_list",
        expected: ["search_capabilities", "execute_capability"],
        present: directChecked && usable ? ["search_capabilities", "execute_capability"] : [],
        missing: directChecked && !usable ? ["search_capabilities", "execute_capability"] : [],
      },
      providerProjection: {
        checked: true,
        provider: providerModel.provider,
        model: providerModel.model,
        source: "provider_capability",
        modelExists: true,
        toolCalling: true,
        present: [],
        missing: [],
      },
    },
    pluginCanaries: { expected: [], present: [], missing: [] },
    compatibility: {
      openwork: { serverVersion: "test", app: null },
      opencode: { expectedVersion: null, actualVersion: null, probe: "not_checked" },
      pluginFileHashes: [],
      supportedFeatures: {
        dynamicMcp: true,
        directoryScoping: true,
        toolIds: true,
        providerToolProjection: true,
        pluginCanaries: true,
      },
      experimentalToolIds: { checked: false, expected: [], present: [], missing: [], includesMcpTools: null },
      experimentalProviderTools: { checked: false, expected: [], present: [], missing: [], includesMcpTools: null },
    },
    toolDenies: [],
    firstFailure: overrides?.firstFailure ?? (usable
      ? null
      : {
          code: "cloud_connection_failed",
          stage: "engine_delivery",
          retryable: true,
          recommendedAction: "Reconnect OpenWork Cloud",
          message: "openwork-cloud MCP is not connected.",
        }),
    checkedAt: new Date(0).toISOString(),
  };
}

function freshToken(now: number): DenMcpToken {
  return {
    token: "fresh-token",
    expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1_000).toISOString(),
    organizationId: scope.orgId,
    scopes: ["mcp"],
    resource: "https://api.example.test/mcp",
  };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  __setCloudMcpUserStateStorageForTest({
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      storage.set(key, value);
    },
    removeItem: (key) => {
      storage.delete(key);
    },
  });
});

afterEach(() => {
  __setCloudMcpUserStateStorageForTest(null);
});

describe("cloud MCP probe storm prevention", () => {
  test("healthy prompt submission skips probe: true when token and recent real probe are fresh", async () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    const freshExpiresAt = new Date(now + 5 * 24 * 60 * 60 * 1_000).toISOString();
    writeCloudMcpSyncMarker({ ...scope, expiresAt: freshExpiresAt, lastRealProbeAt: now - 60_000 });

    const probeOptions: Array<{ probe?: boolean } | undefined> = [];
    const health = await checkCloudMcpSubmissionHealth({
      client: {
        baseUrl: scope.serverBaseUrl,
        getOpenworkCloudMcpHealth: async (_workspaceId, _model, options) => {
          probeOptions.push(options);
          return makeHealth({ usable: true, engineStatus: "connected", directChecked: false, expiresAt: freshExpiresAt });
        },
      },
      denBaseUrl: scope.denBaseUrl,
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      providerModel,
      now,
    });

    expect(probeOptions).toEqual([undefined]);
    expect(assessCloudMcpSubmissionReadiness({ health, providerModel })).toMatchObject({ ready: true });
    expect(readCloudMcpSyncMarker(scope)?.lastRealProbeAt).toBe(now - 60_000);
  });

  test("first submit with missing marker probes once, caches freshness marker, and skips probing next submit", async () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    const freshExpiresAt = new Date(now + 5 * 24 * 60 * 60 * 1_000).toISOString();
    const probeOptions: Array<{ probe?: boolean } | undefined> = [];
    const client = {
      baseUrl: scope.serverBaseUrl,
      getOpenworkCloudMcpHealth: async (
        _workspaceId: string,
        _model?: OpenworkCloudMcpProviderModelContext,
        options?: { probe?: boolean },
      ) => {
        probeOptions.push(options);
        return makeHealth({
          usable: true,
          engineStatus: "connected",
          directChecked: options?.probe === true,
          expiresAt: freshExpiresAt,
        });
      },
    };

    await checkCloudMcpSubmissionHealth({
      client,
      denBaseUrl: scope.denBaseUrl,
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      providerModel,
      now,
    });
    expect(readCloudMcpSyncMarker(scope)?.expiresAt).toBe(freshExpiresAt);

    await checkCloudMcpSubmissionHealth({
      client,
      denBaseUrl: scope.denBaseUrl,
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      providerModel,
      now: now + 10_000,
    });

    expect(probeOptions).toEqual([{ probe: true }, undefined]);
  });

  test("disconnected or expired states still probe and trigger reactive repair/remint on submit", async () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    const expiringSoon = new Date(now + CLOUD_MCP_REFRESH_MARGIN_MS - 60_000).toISOString();
    writeCloudMcpSyncMarker({ ...scope, expiresAt: expiringSoon });
    expect(shouldProbeCloudMcpHealth({ scope, now })).toBe(true);

    const probeOptions: Array<{ probe?: boolean } | undefined> = [];
    let minted = 0;
    let reconciled = 0;
    const repairedHealth = makeHealth({
      usable: true,
      engineStatus: "connected",
      directChecked: true,
      expiresAt: freshToken(now).expiresAt,
    });

    const result = await ensureCloudMcpSubmissionReadiness({
      providerModel,
      wait: async () => undefined,
      check: () => checkCloudMcpSubmissionHealth({
        client: {
          baseUrl: scope.serverBaseUrl,
          getOpenworkCloudMcpHealth: async (_workspaceId, _model, options) => {
            probeOptions.push(options);
            return makeHealth({
              usable: false,
              engineStatus: "failed",
              directChecked: false,
              firstFailure: {
                code: "invalid_mcp_token",
                stage: "transport_auth",
                retryable: true,
                recommendedAction: "Reconnect OpenWork Cloud",
                message: "openwork-cloud token is expired.",
              },
            });
          },
        },
        denBaseUrl: scope.denBaseUrl,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        providerModel,
        now,
      }),
      repair: async () => {
        const synced = await syncCloudControlMcpInBackground({
          workspaceId: scope.workspaceId,
          force: true,
          now,
          settings: { baseUrl: scope.denBaseUrl, authToken: "den-session", activeOrgId: scope.orgId },
          mintToken: async () => {
            minted += 1;
            return freshToken(now);
          },
          client: {
            baseUrl: scope.serverBaseUrl,
            listMcp: async () => ({
              items: [{ name: "openwork-cloud", config: { type: "remote", enabled: true }, source: "config.project" }],
            }),
            getOpenworkCloudMcpHealth: async () => repairedHealth,
            reconcileOpenworkCloudMcp: async () => {
              reconciled += 1;
              return repairedHealth;
            },
          },
        });
        return synced.health;
      },
    });

    expect(probeOptions).toEqual([{ probe: true }]);
    expect(minted).toBe(1);
    expect(reconciled).toBe(1);
    expect(result.outcome).toBe("ready");
  });

  test("routine healthy background maintenance skips probe: true while disconnected state repairs", async () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    writeCloudMcpSyncMarker({ ...scope, expiresAt: freshToken(now).expiresAt, lastRealProbeAt: now - 5 * 60_000 });

    const healthyProbeCalls: Array<{ probe?: boolean } | undefined> = [];
    const healthyResult = await syncCloudControlMcpInBackground({
      workspaceId: scope.workspaceId,
      now,
      settings: { baseUrl: scope.denBaseUrl, authToken: "den-session", activeOrgId: scope.orgId },
      client: {
        baseUrl: scope.serverBaseUrl,
        listMcp: async () => ({
          items: [{ name: "openwork-cloud", config: { type: "remote", enabled: true }, source: "config.project" }],
        }),
        getOpenworkCloudMcpHealth: async (_workspaceId, _model, options) => {
          healthyProbeCalls.push(options);
          return makeHealth({ usable: true, engineStatus: "connected", directChecked: false, expiresAt: freshToken(now).expiresAt });
        },
        reconcileOpenworkCloudMcp: async () => {
          throw new Error("Unexpected reconcile on healthy maintenance tick");
        },
      },
    });
    expect(healthyResult).toMatchObject({ outcome: "ready", status: "unchanged" });
    expect(healthyProbeCalls).toEqual([undefined]);
    expect(readCloudMcpSyncMarker(scope)?.lastRealProbeAt).toBe(now - 5 * 60_000);

    const disconnectedProbeCalls: Array<{ probe?: boolean } | undefined> = [];
    let reminted = 0;
    const repairedResult = await syncCloudControlMcpInBackground({
      workspaceId: scope.workspaceId,
      now,
      settings: { baseUrl: scope.denBaseUrl, authToken: "den-session", activeOrgId: scope.orgId },
      mintToken: async () => {
        reminted += 1;
        return freshToken(now);
      },
      client: {
        baseUrl: scope.serverBaseUrl,
        listMcp: async () => ({
          items: [{ name: "openwork-cloud", config: { type: "remote", enabled: true }, source: "config.project" }],
        }),
        getOpenworkCloudMcpHealth: async (_workspaceId, _model, options) => {
          disconnectedProbeCalls.push(options);
          return makeHealth({ usable: false, engineStatus: "failed", directChecked: false });
        },
        reconcileOpenworkCloudMcp: async () => makeHealth({ usable: true, engineStatus: "connected", directChecked: true }),
      },
    });
    expect(repairedResult).toMatchObject({ outcome: "ready", status: "synced" });
    expect(disconnectedProbeCalls).toEqual([undefined]);
    expect(reminted).toBe(1);
  });

  test("window focus maintenance is throttled when healthy and immediate when failed", () => {
    const start = 1_000_000;
    expect(shouldRunFocusMcpMaintenance({ lastCompletedAt: null, lastOutcome: "idle", now: start })).toBe(true);
    expect(shouldRunFocusMcpMaintenance({
      lastCompletedAt: start,
      lastOutcome: "ready",
      now: start + SESSION_MCP_FOCUS_THROTTLE_MS - 1,
    })).toBe(false);
    expect(shouldRunFocusMcpMaintenance({
      lastCompletedAt: start,
      lastOutcome: "ready",
      now: start + SESSION_MCP_FOCUS_THROTTLE_MS,
    })).toBe(true);
    expect(shouldRunFocusMcpMaintenance({
      lastCompletedAt: start,
      lastOutcome: "failed",
      now: start + 1_000,
    })).toBe(true);
    expect(shouldRunFocusMcpMaintenance({
      lastCompletedAt: start,
      lastOutcome: "retrying",
      now: start + 1_000,
    })).toBe(true);
  });

  test("long-lived tokens still run a periodic real probe after CLOUD_MCP_REAL_PROBE_INTERVAL_MS without non-probed overwrites", async () => {
    const t0 = Date.parse("2026-11-30T12:00:00.000Z");
    const expiresAt = freshToken(t0).expiresAt;
    writeCloudMcpSyncMarker({ ...scope, expiresAt, lastRealProbeAt: t0 });

    const probeOptions: Array<{ probe?: boolean } | undefined> = [];
    const runAt = (now: number) => syncCloudControlMcpInBackground({
      workspaceId: scope.workspaceId,
      now,
      settings: { baseUrl: scope.denBaseUrl, authToken: "den-session", activeOrgId: scope.orgId },
      client: {
        baseUrl: scope.serverBaseUrl,
        listMcp: async () => ({
          items: [{ name: "openwork-cloud", config: { type: "remote", enabled: true }, source: "config.project" }],
        }),
        getOpenworkCloudMcpHealth: async (_workspaceId, _model, options) => {
          probeOptions.push(options);
          return makeHealth({
            usable: true,
            engineStatus: "connected",
            directChecked: options?.probe === true,
            expiresAt,
          });
        },
        reconcileOpenworkCloudMcp: async () => {
          throw new Error("Unexpected reconcile");
        },
      },
    });

    await runAt(t0 + 10 * 60_000);
    await runAt(t0 + 25 * 60_000);
    expect(probeOptions).toEqual([undefined, undefined]);
    expect(readCloudMcpSyncMarker(scope)?.lastRealProbeAt).toBe(t0);

    const tDue = t0 + CLOUD_MCP_REAL_PROBE_INTERVAL_MS;
    await runAt(tDue);
    expect(probeOptions).toEqual([undefined, undefined, { probe: true }]);
    expect(readCloudMcpSyncMarker(scope)?.lastRealProbeAt).toBe(tDue);

    await runAt(tDue + 5 * 60_000);
    expect(probeOptions).toEqual([undefined, undefined, { probe: true }, undefined]);
    expect(readCloudMcpSyncMarker(scope)?.lastRealProbeAt).toBe(tDue);
  });

  test("maintenance retry jitter spreads delays within [50%, 100%] of the scheduled delay", () => {
    expect(jitterCloudMcpRetryDelay(0, () => 0.5)).toBe(0);
    expect(jitterCloudMcpRetryDelay(1_000, () => 0)).toBe(500);
    expect(jitterCloudMcpRetryDelay(1_000, () => 0.5)).toBe(750);
    expect(jitterCloudMcpRetryDelay(1_000, () => 1)).toBe(1_000);
    expect(jitterCloudMcpRetryDelay(60_000, () => 0)).toBe(30_000);
  });
});
