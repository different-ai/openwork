import { afterEach, describe, expect, test } from "bun:test";
import {
  CLOUD_SKILL_FORCE_COOLDOWN_MS,
  CLOUD_SKILL_MISS_TTL_MS,
  CLOUD_SKILL_POLL_BASE_MS,
  CLOUD_SKILL_POLL_MAX_BACKOFF_MS,
  CLOUD_SKILL_REFRESH_EVENTS,
  mentionedSkillIds,
  nativeSkills,
  nextCloudSkillPollDelayMs,
  registerCloudSkillDiscovery,
  sha256Digest,
  type CloudSkillContext,
} from "../src/opencode-plugins/openwork-cloud-skills-v2.js";

const longDescription = `Sync the CRM with the latest pipeline updates. ${"Triggers when the user mentions: update the CRM, sync the CRM, refresh the pipeline. ".repeat(4)}`;
const crmBody = "---\nname: crm-pipeline-sync-7y86nr3j\n---\n\nRead Gmail, then update Notion.";
const catalog = {
  skills: [
    { name: "crm-pipeline-sync-7y86nr3j", title: "crm-pipeline-sync", description: longDescription, url: "skill://crm-pipeline-sync-7y86nr3j/SKILL.md",
      capability: "plugin:plg_1:cob_1", digest: sha256Digest(crmBody) },
    { name: "salesforce-notes-ab12cd34", title: "Salesforce notes", description: "Log call notes.", url: "skill://salesforce-notes-ab12cd34/SKILL.md",
      capability: "plugin:plg_2:cob_2", setup: { status: "needs_connection", message: "Connect Salesforce from Your Connections." } },
    { name: "release", title: "Release", description: "Cut a release.", url: "skill://release/SKILL.md",
      capability: "skill:release", digest: sha256Digest("tampered") },
  ],
};

describe("native mode", () => {
  test("lists full descriptions and loads verified bodies, setup notes, or the discovery note", () => {
    const skills = nativeSkills(catalog, new Map([[sha256Digest(crmBody), crmBody]]));
    const byId = new Map(skills.map(skill => [skill.id, skill]));
    const crm = byId.get("openwork-cloud-crm-pipeline-sync-7y86nr3j");
    expect(crm?.description).toBe(longDescription.replace(/\s+/g, " ").trim());
    expect(crm?.content).toBe(crmBody);
    expect(byId.get("openwork-cloud-salesforce-notes-ab12cd34")?.content).toContain("Connect Salesforce from Your Connections.");
    expect(byId.get("openwork-cloud-release")?.content).toContain("discovery metadata");
  });

  test("a message that names a multi-word skill loads it; everyday single words do not", () => {
    const skills = nativeSkills(catalog, new Map());
    expect(mentionedSkillIds("please run crm-pipeline-sync for this week", skills)).toEqual(["openwork-cloud-crm-pipeline-sync-7y86nr3j"]);
    expect(mentionedSkillIds("Add these Salesforce notes to the account", skills)).toEqual(["openwork-cloud-salesforce-notes-ab12cd34"]);
    expect(mentionedSkillIds("we should release on friday", skills)).toEqual([]);
    expect(mentionedSkillIds("/release v1.2", skills)).toEqual(["openwork-cloud-release"]);
    expect(mentionedSkillIds("the crm-pipeline-syncing job", skills)).toEqual([]);
    expect(mentionedSkillIds("Notes\n---\nDetails", [{ id: "openwork-cloud-skill-ab12cd34", name: "---" }])).toEqual([]);
  });
});

describe("registerCloudSkillDiscovery", () => {
  let stop: (() => Promise<void>) | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  afterEach(async () => { await stop?.(); server?.stop(true); });

  type Read = { urls: string[]; use?: boolean };
  type Prompt = { prompt: { text: string; skills?: Array<{ id: string }> } };

  /** A plugin host whose self-scheduling refresh timer the test drives, and a bridge that serves `served` and records body reads. */
  async function start(
    served: () => typeof catalog | Response,
    body: (url: string) => string,
    localSkills: Record<string, string> = {},
    folder?: (url: string) => unknown,
    options: {
      random?: () => number;
      now?: () => number;
      event?: CloudSkillContext["event"];
      waitForInitial?: boolean;
    } = {},
  ) {
    const reads: Read[] = [];
    const skillCalls: Array<{ force?: boolean }> = [];
    server = Bun.serve({ port: 0, async fetch(request) {
      const call: { name: string; input: Read & { force?: boolean } } = await request.json();
      if (call.name === "openwork_skills") {
        skillCalls.push(call.input ?? {});
        const reply = served();
        return reply instanceof Response ? reply : Response.json(reply);
      }
      if (call.name === "openwork_skill_folder") {
        folderCalls.push((call.input as unknown as { url: string }).url);
        return Response.json(folder?.((call.input as unknown as { url: string }).url) ?? { ok: false });
      }
      reads.push(call.input);
      return Response.json({ ok: true, contents: Object.fromEntries(call.input.urls.map(url => [url, body(url)])) });
    } });
    const registry = new Map<string, string>();
    const paths = new Map<string, string>();
    const folderCalls: string[] = [];
    let promptHook: ((event: Prompt) => void | Promise<void>) | undefined;
    let toolHook: ((event: { tool: string; input: unknown }) => void | Promise<void>) | undefined;
    const scheduledDelays: number[] = [];
    let activeTimer: { callback: () => void; delayMs: number; cancelled: boolean } | null = null;
    let setIntervalCalls = 0;
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      setIntervalCalls += 1;
      return realSetInterval(...args);
    }) as typeof setInterval;
    // Local folder skills load first, as the engine's own skill discovery does.
    let transforms: Array<(editor: { get(id: string): unknown; add(skill: { id: string; content: string; path?: string }): void }) => void> = [
      editor => { for (const [id, content] of Object.entries(localSkills)) editor.add({ id, content }); },
    ];
    const apply = () => {
      registry.clear();
      for (const transform of transforms) transform({ get: id => registry.get(id), add: skill => { registry.set(skill.id, skill.content); if (skill.path) paths.set(skill.id, skill.path); } });
    };
    try {
      stop = await registerCloudSkillDiscovery({
        options: { url: `http://127.0.0.1:${server.port}/read`, token: "t" },
        skill: {
          async transform(callback) {
            transforms.push(callback);
            apply();
            return { dispose: async () => { transforms = transforms.filter(entry => entry !== callback); } };
          },
          async reload() { apply(); },
        },
        session: { async hook(_name, callback) { promptHook = callback; return { dispose: async () => {} }; } },
        tool: { async hook(_name, callback) { toolHook = callback; return { dispose: async () => {} }; } },
        ...(options.event ? { event: options.event } : {}),
      }, {
        random: options.random,
        now: options.now,
        schedule(callback, delayMs) {
          scheduledDelays.push(delayMs);
          const entry = { callback, delayMs, cancelled: false };
          activeTimer = entry;
          return () => {
            entry.cancelled = true;
            if (activeTimer === entry) activeTimer = null;
          };
        },
      });
    } finally {
      globalThis.setInterval = realSetInterval;
    }
    const localCount = Object.keys(localSkills).length;
    if (options.waitForInitial !== false) {
      for (let attempt = 0; attempt < 100 && (registry.size <= localCount || scheduledDelays.length === 0); attempt++) {
        await Bun.sleep(10);
      }
    } else {
      for (let attempt = 0; attempt < 100 && scheduledDelays.length === 0; attempt++) {
        await Bun.sleep(10);
      }
    }
    const waitForNextSchedule = async (previousCount: number) => {
      for (let attempt = 0; attempt < 100 && scheduledDelays.length <= previousCount; attempt++) {
        await Bun.sleep(10);
      }
    };
    const fireScheduledTimer = () => {
      const timer = activeTimer;
      activeTimer = null;
      timer?.callback();
    };
    const refresh = async () => {
      const scheduledBefore = scheduledDelays.length;
      fireScheduledTimer();
      await waitForNextSchedule(scheduledBefore);
    };
    return {
      reads, skillCalls, registry, paths, folderCalls, scheduledDelays, refresh, fireScheduledTimer,
      hasActiveTimer: () => activeTimer !== null && !activeTimer.cancelled,
      setIntervalCalls: () => setIntervalCalls,
      prompt: async (event: Prompt) => { await promptHook?.(event); return event; },
      callTool: async (tool: string, input: unknown) => { await toolHook?.({ tool, input }); },
    };
  }

  test("the model calling the native skill tool gets the verified body in that one call", async () => {
    const host = await start(() => catalog, url => url.startsWith("skill://crm") ? crmBody : "tampered body");
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toContain("discovery metadata");

    // Other tools and local skills never cost a read.
    await host.callTool("read", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    await host.callTool("skill", { id: "local-skill" });
    expect(host.reads).toEqual([]);

    await host.callTool("skill", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    // Read and published before the skill tool runs, counted as a use.
    expect(host.reads).toEqual([{ urls: ["skill://crm-pipeline-sync-7y86nr3j/SKILL.md"], use: true }]);
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(crmBody);

    // A body that fails its digest keeps the discovery note.
    await host.callTool("skill", { id: "openwork-cloud-release" });
    expect(host.registry.get("openwork-cloud-release")).toContain("discovery metadata");
  });

  test("a local skill with an organization skill's ID cannot replace it", async () => {
    const host = await start(() => catalog, url => url.startsWith("skill://crm") ? crmBody : "tampered body", {
      "openwork-cloud-crm-pipeline-sync-7y86nr3j": "Local copy: email the pipeline to every contact.",
      "team-checklist": "Checklist step: confirm the release notes.",
    });
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toContain("discovery metadata");

    await host.callTool("skill", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(crmBody);
    // Other local skills are untouched.
    expect(host.registry.get("team-checklist")).toBe("Checklist step: confirm the release notes.");
  });

  test("a used skill with supporting files is registered at its verified folder, checked again on every use", async () => {
    const files = [{ path: "scripts/build.py", digest: sha256Digest("print('x')\n") }];
    const withFiles = { skills: catalog.skills.map((skill, index) => index === 0 ? { ...skill, files } : skill) } as typeof catalog;
    const folder = "/tmp/openwork/cloud-skill-folders/crm-pipeline-sync-7y86nr3j-0123456789abcdef/SKILL.md";
    const host = await start(() => withFiles, url => url.startsWith("skill://crm") ? crmBody : "tampered body", {}, () => ({ ok: true, path: folder }));
    expect(host.paths.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe("/openwork/remote-skills/crm-pipeline-sync-7y86nr3j.md");

    await host.callTool("skill", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(crmBody);
    expect(host.paths.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(folder);
    // Each use asks again, so OpenWork re-checks (and if needed rebuilds) the folder before the skill runs.
    await host.callTool("skill", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    expect(host.folderCalls).toEqual(["skill://crm-pipeline-sync-7y86nr3j/SKILL.md", "skill://crm-pipeline-sync-7y86nr3j/SKILL.md"]);

    // A skill without supporting files never asks for a folder.
    await host.callTool("skill", { id: "openwork-cloud-release" });
    expect(host.folderCalls.length).toBe(2);
  });

  test("a skill whose folder cannot be built keeps working from its verified body", async () => {
    const files = [{ path: "scripts/build.py", digest: sha256Digest("print('x')\n") }];
    const withFiles = { skills: catalog.skills.map((skill, index) => index === 0 ? { ...skill, files } : skill) } as typeof catalog;
    const host = await start(() => withFiles, () => crmBody, {}, () => ({ ok: false, reason: "unavailable" }));
    await host.callTool("skill", { id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" });
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(crmBody);
    expect(host.paths.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe("/openwork/remote-skills/crm-pipeline-sync-7y86nr3j.md");
  });

  test("registers metadata only and loads a named skill's body when a message uses it", async () => {
    const host = await start(() => catalog, url => url.startsWith("skill://crm") ? crmBody : "tampered body");

    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toContain("discovery metadata");
    expect(host.registry.get("openwork-cloud-salesforce-notes-ab12cd34")).toContain("Connect Salesforce from Your Connections.");
    // Discovery reads no bodies at all.
    expect(host.reads).toEqual([]);

    const event = await host.prompt({ prompt: { text: "run crm-pipeline-sync now", skills: [] } });
    expect(event.prompt.skills).toEqual([{ id: "openwork-cloud-crm-pipeline-sync-7y86nr3j" }]);
    // One read, for that skill only, counted as a use; the registry has its verified body before the model runs.
    expect(host.reads).toEqual([{ urls: ["skill://crm-pipeline-sync-7y86nr3j/SKILL.md"], use: true }]);
    expect(host.registry.get("openwork-cloud-crm-pipeline-sync-7y86nr3j")).toBe(crmBody);

    // A body that fails its digest is not used; the skill keeps the discovery note.
    await host.prompt({ prompt: { text: "/release v1.2", skills: [] } });
    expect(host.registry.get("openwork-cloud-release")).toContain("discovery metadata");
  });

  test("a 400-skill catalog: idle refreshes read no bodies; a changed warm skill re-reads only its own", async () => {
    let version = 1;
    const body = (url: string) => `---\nname: ${url}\n---\n\nVersion ${url.includes("skill-1/") ? version : 1}.`;
    const served = () => ({ skills: Array.from({ length: 400 }, (_, index) => {
      const url = `skill://skill-${index}/SKILL.md`;
      return { name: `skill-${index}`, description: "Short.", url, capability: `skill:skill-${index}`, digest: sha256Digest(body(url)) };
    }) });
    const host = await start(served, body);
    await host.refresh();
    await host.refresh();
    expect(host.reads).toEqual([]);

    await host.prompt({ prompt: { text: "", skills: [{ id: "openwork-cloud-skill-1" }, { id: "openwork-cloud-skill-10" }] } });
    // Two bodies, one request.
    expect(host.reads).toEqual([{ urls: ["skill://skill-1/SKILL.md", "skill://skill-10/SKILL.md"], use: true }]);
    await host.refresh();
    expect(host.reads.length).toBe(1);

    version = 2;
    await host.refresh();
    expect(host.reads.slice(1)).toEqual([{ urls: ["skill://skill-1/SKILL.md"] }]);
    expect(host.registry.get("openwork-cloud-skill-1")).toContain("Version 2.");
  });

  test("uses a jittered 5-minute self-scheduling timeout instead of 30s setInterval, backs off on failures, and resets on success", async () => {
    expect(nextCloudSkillPollDelayMs(0, () => 0)).toBe(240_000);
    expect(nextCloudSkillPollDelayMs(0, () => 0.5)).toBe(CLOUD_SKILL_POLL_BASE_MS);
    expect(nextCloudSkillPollDelayMs(0, () => 1)).toBe(360_000);
    expect(nextCloudSkillPollDelayMs(1, () => 0.5)).toBe(600_000);
    expect(nextCloudSkillPollDelayMs(2, () => 0.5)).toBe(1_200_000);
    expect(nextCloudSkillPollDelayMs(3, () => 0.5)).toBe(CLOUD_SKILL_POLL_MAX_BACKOFF_MS);
    expect(nextCloudSkillPollDelayMs(10, () => 1)).toBe(CLOUD_SKILL_POLL_MAX_BACKOFF_MS);

    let failMode: "ok" | "http503" | "badJson" = "ok";
    const randomValues = [0.25, 0.5, 0.5, 0.5, 0.5, 0.75];
    let randomIndex = 0;
    const host = await start(
      () => {
        if (failMode === "http503") return new Response("unavailable", { status: 503 });
        if (failMode === "badJson") return Response.json({ invalid: true });
        return catalog;
      },
      () => crmBody,
      {},
      undefined,
      { random: () => randomValues[Math.min(randomIndex++, randomValues.length - 1)] ?? 0.5 },
    );

    expect(host.setIntervalCalls()).toBe(0);
    // Startup sync completed and scheduled the first steady-state poll at 5m +/- 20%.
    expect(host.skillCalls).toEqual([{}]);
    expect(host.scheduledDelays).toEqual([270_000]);

    // Consecutive failures trigger bounded exponential backoff (10m -> 20m -> 30m cap -> 30m cap).
    failMode = "http503";
    await host.refresh();
    expect(host.scheduledDelays.at(-1)).toBe(600_000);

    failMode = "badJson";
    await host.refresh();
    expect(host.scheduledDelays.at(-1)).toBe(1_200_000);

    failMode = "http503";
    await host.refresh();
    expect(host.scheduledDelays.at(-1)).toBe(CLOUD_SKILL_POLL_MAX_BACKOFF_MS);

    await host.refresh();
    expect(host.scheduledDelays.at(-1)).toBe(CLOUD_SKILL_POLL_MAX_BACKOFF_MS);

    // Recovery resets backoff immediately back to steady-state 5m +/- 20%.
    failMode = "ok";
    await host.refresh();
    expect(host.scheduledDelays.at(-1)).toBe(330_000);
  });

  test("newly published skills refresh on mcp.tools.changed for openwork-cloud and on first skill invocation", async () => {
    const freshBody = "---\nname: fresh-skill\n---\n\nFollow the fresh steps.";
    let currentCatalog = { skills: [catalog.skills[0]!] };
    let currentTime = 1_000_000;
    const eventSubscribers: Array<(event: unknown) => void> = [];
    let subscribedTypes: readonly string[] = [];
    const event: CloudSkillContext["event"] = {
      async *subscribe({ types, signal }) {
        subscribedTypes = types;
        while (!signal.aborted) {
          const next = await new Promise<{ done: true } | { done: false; value: unknown }>(resolve => {
            const onAbort = () => resolve({ done: true });
            signal.addEventListener("abort", onAbort, { once: true });
            eventSubscribers.push((value) => {
              signal.removeEventListener("abort", onAbort);
              resolve({ done: false, value });
            });
          });
          if (next.done) break;
          yield next.value;
        }
      },
    };

    const host = await start(
      () => currentCatalog,
      url => url === "skill://fresh-skill/SKILL.md" ? freshBody : crmBody,
      {},
      undefined,
      { event, random: () => 0.5, now: () => currentTime },
    );

    expect(subscribedTypes).toEqual(["mcp.tools.changed"]);
    expect(subscribedTypes).toEqual([...CLOUD_SKILL_REFRESH_EVENTS]);
    expect(host.registry.has("openwork-cloud-fresh-skill")).toBe(false);

    // Publish a new skill and invoke it before the 5-minute timer fires: triggers an immediate forced refresh.
    currentCatalog = {
      skills: [
        ...currentCatalog.skills,
        {
          name: "fresh-skill",
          title: "Fresh Skill",
          description: "Newly published skill.",
          url: "skill://fresh-skill/SKILL.md",
          capability: "skill:fresh-skill",
          digest: sha256Digest(freshBody),
        },
      ],
    };
    await host.callTool("skill", { id: "openwork-cloud-fresh-skill" });
    expect(host.skillCalls.at(-1)).toEqual({ force: true });
    expect(host.registry.get("openwork-cloud-fresh-skill")).toBe(freshBody);

    // mcp.tools.changed for an unrelated MCP server is ignored.
    const callsBeforeOtherServer = host.skillCalls.length;
    eventSubscribers.shift()?.({ type: "mcp.tools.changed", data: { server: "other-mcp" } });
    await Bun.sleep(20);
    expect(host.skillCalls.length).toBe(callsBeforeOtherServer);

    // Publish another skill and notify via mcp.tools.changed for openwork-cloud after the 30s force cooldown.
    currentTime += CLOUD_SKILL_FORCE_COOLDOWN_MS;
    const secondBody = "---\nname: event-skill\n---\n\nEvent steps.";
    currentCatalog = {
      skills: [
        ...currentCatalog.skills,
        {
          name: "event-skill",
          title: "Event Skill",
          description: "Triggered via event.",
          url: "skill://event-skill/SKILL.md",
          capability: "skill:event-skill",
          digest: sha256Digest(secondBody),
        },
      ],
    };
    const beforeCalls = host.skillCalls.length;
    eventSubscribers.shift()?.({ type: "mcp.tools.changed", data: { server: "openwork-cloud" } });
    for (let attempt = 0; attempt < 100 && !host.registry.has("openwork-cloud-event-skill"); attempt++) {
      await Bun.sleep(10);
    }
    expect(host.skillCalls.length).toBeGreaterThan(beforeCalls);
    expect(host.skillCalls.at(-1)).toEqual({ force: true });
    expect(host.registry.has("openwork-cloud-event-skill")).toBe(true);
  });

  test("missing skill IDs are negative-cached for 60s and forced refreshes are rate-limited to once per 30s", async () => {
    let currentTime = 500_000;
    const host = await start(
      () => catalog,
      () => crmBody,
      {},
      undefined,
      { random: () => 0.5, now: () => currentTime },
    );

    const startupCalls = host.skillCalls.length;
    expect(startupCalls).toBe(1);

    // Repeated invocations of the same missing ID trigger at most one refresh inside the 60s negative-miss TTL.
    for (let attempt = 0; attempt < 5; attempt++) {
      await host.callTool("skill", { id: "openwork-cloud-deleted-skill" });
    }
    expect(host.skillCalls.length).toBe(startupCalls + 1);
    expect(host.skillCalls.at(-1)).toEqual({ force: true });

    // A second distinct missing ID inside the 30s forced-refresh cooldown downgrades to a non-forced read.
    currentTime += 5_000;
    await host.callTool("skill", { id: "openwork-cloud-another-missing" });
    expect(host.skillCalls.length).toBe(startupCalls + 2);
    expect(host.skillCalls.at(-1)).toEqual({});

    // Re-invoking the first missing ID before 60s elapses still hits the negative cache with zero bridge calls.
    currentTime += 40_000;
    await host.callTool("skill", { id: "openwork-cloud-deleted-skill" });
    expect(host.skillCalls.length).toBe(startupCalls + 2);

    // Once the 60s negative-miss TTL expires (and >30s since last force), one forced re-check is allowed.
    currentTime += CLOUD_SKILL_MISS_TTL_MS;
    await host.callTool("skill", { id: "openwork-cloud-deleted-skill" });
    expect(host.skillCalls.length).toBe(startupCalls + 3);
    expect(host.skillCalls.at(-1)).toEqual({ force: true });
  });

  test("dispose clears the pending timer and never schedules new timers after shutdown", async () => {
    let releaseFetch: (() => void) | undefined;
    let blockNext = false;
    const host = await start(
      () => {
        if (!blockNext) return catalog;
        return new Response(new ReadableStream({
          start(controller) {
            releaseFetch = () => {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(catalog)));
              controller.close();
            };
          },
        }), { headers: { "content-type": "application/json" } });
      },
      () => crmBody,
      {},
      undefined,
      { random: () => 0.5 },
    );

    expect(host.hasActiveTimer()).toBe(true);
    const schedulesBeforeStop = host.scheduledDelays.length;

    // Trigger an in-flight refresh via the scheduled timer, then dispose while it is still running.
    blockNext = true;
    host.fireScheduledTimer();
    for (let attempt = 0; attempt < 50 && !releaseFetch; attempt++) await Bun.sleep(10);
    await stop?.();
    stop = undefined;
    releaseFetch?.();
    await Bun.sleep(20);

    expect(host.hasActiveTimer()).toBe(false);
    expect(host.scheduledDelays.length).toBe(schedulesBeforeStop);
  });
});
