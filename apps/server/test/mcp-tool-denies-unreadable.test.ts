import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { diagnoseMcpToolDenies } from "../src/mcp.js";
import type { ServerTelemetryContext } from "../src/telemetry.js";
import { opencodeConfigPath } from "../src/workspace-files.js";

const previousTelemetry = globalThis.__openworkDesktopTelemetry;
const previousConfigDir = process.env.OPENCODE_CONFIG_DIR;

afterEach(() => {
  globalThis.__openworkDesktopTelemetry = previousTelemetry;
  if (previousConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR;
  else process.env.OPENCODE_CONFIG_DIR = previousConfigDir;
});

describe("diagnoseMcpToolDenies", () => {
  test("treats an unreadable config layer as empty and reports it", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-mcp-denies-"));
    process.env.OPENCODE_CONFIG_DIR = await mkdtemp(join(tmpdir(), "openwork-mcp-global-"));
    // A directory at the config path passes the exists() check but fails the read itself.
    await mkdir(opencodeConfigPath(root), { recursive: true });

    const captured: { error: unknown; context?: ServerTelemetryContext }[] = [];
    globalThis.__openworkDesktopTelemetry = {
      captureException: (error, context) => {
        captured.push({ error, context });
        return true;
      },
    };

    const denies = await diagnoseMcpToolDenies(root, "openwork-cloud");

    expect(denies).toEqual([]);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.context?.tags?.operation).toBe("mcp.diagnose_tool_denies");
    expect(captured[0]?.context?.tags?.config_layer).toBe("config.project");
  });
});
