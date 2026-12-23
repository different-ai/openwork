import { budgetLibrarySkillDiscovery, desktopLibraryDiscoveryContent } from "@openwork/agent-rules/plugins/library-skills";
import { desktopAgentHost, materializeDesktopLibrarySkillFolder, readDesktopLibrarySkillBodies, type DesktopLibrarySkill } from "../agent-host.js";
import { registerCloudAgents, type CloudAgentContext } from "./openwork-cloud-agents-v2.js";

export { sha256Digest } from "../agent-host.js";
type CatalogSkill = DesktopLibrarySkill;
type Catalog = { skills: CatalogSkill[] };

type NativeSkill = { id: string; name: string; description: string; path: string; content: string };
type Registration = { dispose(): Promise<void> };
type PromptEvent = { prompt: { text: string; skills?: Array<{ id: string }> } };
type ToolEvent = { tool: string; input: unknown; sessionID?: string };
export type CloudSkillContext = CloudAgentContext & {
  options: { url: string; token: string };
  skill: {
    transform(callback: (editor: { get(id: string): unknown; add(skill: NativeSkill): void }) => void): Promise<Registration>;
    reload(): Promise<void>;
  };
  session?: { hook(name: "prompt", callback: (event: PromptEvent) => void | Promise<void>): Promise<Registration> };
  tool?: { hook(name: "execute.before", callback: (event: ToolEvent) => void | Promise<void>): Promise<Registration> };
  event?: { subscribe(options: { types: readonly string[]; signal: AbortSignal }): AsyncIterable<unknown> };
};

export type CloudSkillDiscoveryOptions = {
  random?: () => number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
};

function skillToolId(event: ToolEvent): string | null {
  if (event.tool !== "skill" || typeof event.input !== "object" || event.input === null || !("id" in event.input)) return null;
  return typeof event.input.id === "string" ? event.input.id : null;
}

function isCloudMcpToolsChangedEvent(event: unknown): boolean {
  if (typeof event !== "object" || event === null) return false;
  if ("type" in event && event.type !== "mcp.tools.changed") return false;
  if ("data" in event && typeof event.data === "object" && event.data !== null && "server" in event.data) {
    return event.data.server === "openwork-cloud";
  }
  return true;
}

export const CLOUD_SKILL_ID_PREFIX = "openwork-cloud-";
export const CLOUD_SKILL_POLL_BASE_MS = 5 * 60_000;
export const CLOUD_SKILL_POLL_JITTER_RATIO = 0.2;
export const CLOUD_SKILL_POLL_MAX_BACKOFF_MS = 30 * 60_000;
export const CLOUD_SKILL_FORCE_COOLDOWN_MS = 30_000;
export const CLOUD_SKILL_MISS_TTL_MS = 60_000;
export const CLOUD_SKILL_MISS_CACHE_MAX = 128;
export const CLOUD_SKILL_REFRESH_EVENTS = ["mcp.tools.changed"] as const;

export function nextCloudSkillPollDelayMs(
  consecutiveFailures: number,
  random: () => number = Math.random,
): number {
  const failures = Math.max(0, Math.floor(consecutiveFailures));
  const baseDelay = Math.min(
    CLOUD_SKILL_POLL_MAX_BACKOFF_MS,
    CLOUD_SKILL_POLL_BASE_MS * (2 ** failures),
  );
  const jitter = 1 + (random() * 2 - 1) * CLOUD_SKILL_POLL_JITTER_RATIO;
  return Math.max(1, Math.min(CLOUD_SKILL_POLL_MAX_BACKOFF_MS, Math.round(baseDelay * jitter)));
}
const MAX_MENTIONED_SKILLS = 3;
const MAX_WARM_SKILLS = 8;

const skillId = (skill: CatalogSkill) => `${CLOUD_SKILL_ID_PREFIX}${skill.name}`;
const skillPath = (skill: CatalogSkill) => `/openwork/remote-skills/${skill.name}.md`;

const folderKey = (skill: CatalogSkill) => skill.digest && skill.files?.length
  ? JSON.stringify([skill.name, skill.digest, skill.files.map(file => [file.path, file.digest])])
  : null;

function setupContent(skill: CatalogSkill, setup: { status: string; message: string }): string {
  return [
    `This organization skill is not ready yet (${setup.status}). Its instructions are withheld until it is set up.`,
    setup.message,
    `Tell the person what to set up. Once it is ready, get_skill with ${JSON.stringify({ name: skill.capability })} returns the full skill.`,
  ].join("\n");
}

export function nativeSkills(catalog: Catalog, contents: ReadonlyMap<string, string>, folders: ReadonlyMap<string, string> = new Map()): NativeSkill[] {
  const listed = budgetLibrarySkillDiscovery(catalog.skills, (skill, name, description) => {
    const body = !skill.setup && skill.digest ? contents.get(skill.digest) : undefined;
    const content = skill.setup ? setupContent(skill, skill.setup) : body ?? desktopLibraryDiscoveryContent(skill.capability);
    return { id: skillId(skill), name, description, path: skillPath(skill), content };
  });
  const byId = new Map(catalog.skills.map(skill => [skillId(skill), skill]));
  return listed.map(native => {
    const skill = byId.get(native.id);
    const key = skill && !skill.setup && skill.digest && contents.has(skill.digest) ? folderKey(skill) : null;
    const folder = key ? folders.get(key) : undefined;
    return folder ? { ...native, path: folder } : native;
  });
}

function plainName(name: string): string {
  return name.replace(/-(?=[a-z0-9]*\d)[a-z0-9]{8}$/, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function mentionedSkillIds(text: string, skills: ReadonlyArray<Pick<NativeSkill, "id" | "name">>): string[] {
  const haystack = text.toLowerCase();
  const ids: string[] = [];
  for (const skill of skills) {
    if (ids.length === MAX_MENTIONED_SKILLS) break;
    const phrases = new Set([plainName(skill.id.slice(CLOUD_SKILL_ID_PREFIX.length)), skill.name.toLowerCase().trim()]);
    const named = [...phrases].some(phrase => {
      if (phrase.length < 3 || !/[\p{L}\p{N}]/u.test(phrase)) return false;
      const multiWord = /[\s-]/.test(phrase);
      const pattern = multiWord
        ? `(^|[^a-z0-9-])[/$]?${escapeRegExp(phrase)}($|[^a-z0-9-])`
        : `(^|[^a-z0-9-])[/$]${escapeRegExp(phrase)}($|[^a-z0-9-])`;
      return new RegExp(pattern).test(haystack);
    });
    if (named) ids.push(skill.id);
  }
  return ids;
}

export async function registerCloudSkillDiscovery(
  context: CloudSkillContext,
  options: CloudSkillDiscoveryOptions = {},
) {
  let skills: NativeSkill[] = [];
  let catalog: Catalog = { skills: [] };
  let fingerprint = "[]";
  let closed = false;
  let refreshing = false;
  let consecutiveFailures = 0;
  let pendingRefresh = false;
  let pendingForce = false;
  let lastForcedAt = Number.NEGATIVE_INFINITY;
  let cancelTimer: (() => void) | undefined;
  let inflightRefresh: Promise<void> | undefined;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((callback: () => void, delayMs: number) => {
    const handle = setTimeout(callback, delayMs);
    handle.unref();
    return () => clearTimeout(handle);
  });
  const contents = new Map<string, string>();
  const folders = new Map<string, string>();
  const missingSkills = new Map<string, number>();
  const warm: string[] = [];
  const controller = new AbortController();
  let registration: Registration | undefined;
  let promptHook: Registration | undefined;
  let toolHook: Registration | undefined;

  const host = desktopAgentHost(context.options);
  const agents = await registerCloudAgents(context, async () => {
    const response = await fetch(context.options.url, {
      method: "POST", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      headers: { Authorization: `Bearer ${context.options.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "openwork_agents", input: {} }),
    });
    return response.ok ? await response.json() : null;
  });

  const readBodies = async (entries: CatalogSkill[], use: boolean) => {
    for (const [digest, body] of await readDesktopLibrarySkillBodies(context.options, entries, use, controller.signal)) contents.set(digest, body);
  };

  const ensureFolders = async (entries: CatalogSkill[]) => {
    for (const skill of entries) {
      const key = folderKey(skill);
      if (!key || skill.setup || !skill.url || !skill.digest || !contents.has(skill.digest)) continue;
      const path = await materializeDesktopLibrarySkillFolder(context.options, skill.url, controller.signal).catch(() => null);
      if (path !== null) folders.set(key, path);
      else folders.delete(key);
    }
  };

  const warmEntries = () => {
    const listed = new Set(nativeSkills(catalog, contents).map(skill => skill.id));
    return catalog.skills.filter(skill => warm.includes(skillId(skill)) && listed.has(skillId(skill)));
  };

  let publishing = Promise.resolve();
  const publish = () => {
    publishing = publishing.catch(() => {}).then(async () => {
      const wanted = new Set(warmEntries().flatMap(skill => skill.digest && !skill.setup ? [skill.digest] : []));
      for (const digest of contents.keys()) if (!wanted.has(digest)) contents.delete(digest);
      const wantedFolders = new Set(warmEntries().flatMap(skill => folderKey(skill) ?? []));
      for (const key of folders.keys()) if (!wantedFolders.has(key)) folders.delete(key);
      const next = nativeSkills(catalog, contents, folders);
      const key = JSON.stringify(next);
      if (closed || key === fingerprint) return;
      skills = next;
      if (skills.length === 0) {
        const current = registration;
        registration = undefined;
        await current?.dispose();
      } else if (!registration) {
        const current = await context.skill.transform(editor => {
          for (const skill of skills) editor.add(skill);
        });
        if (closed) { await current.dispose(); return; }
        registration = current;
      } else {
        await context.skill.reload();
      }
      fingerprint = key;
    });
    return publishing;
  };

  const clearTimer = () => {
    cancelTimer?.();
    cancelTimer = undefined;
  };

  const scheduleNext = () => {
    if (closed) return;
    clearTimer();
    const delayMs = nextCloudSkillPollDelayMs(consecutiveFailures, random);
    cancelTimer = schedule(() => {
      cancelTimer = undefined;
      void refresh(false);
    }, delayMs);
  };

  const isCachedMissing = (id: string): boolean => {
    const expiresAt = missingSkills.get(id);
    if (expiresAt === undefined) return false;
    if (expiresAt > now()) return true;
    missingSkills.delete(id);
    return false;
  };

  const rememberMissing = (id: string): void => {
    missingSkills.delete(id);
    missingSkills.set(id, now() + CLOUD_SKILL_MISS_TTL_MS);
    while (missingSkills.size > CLOUD_SKILL_MISS_CACHE_MAX) {
      const oldest = missingSkills.keys().next().value;
      if (oldest === undefined) break;
      missingSkills.delete(oldest);
    }
  };

  const refresh = (force = false): Promise<void> => {
    if (closed) return Promise.resolve();
    if (refreshing) {
      pendingRefresh = true;
      pendingForce = pendingForce || force;
      return inflightRefresh ?? Promise.resolve();
    }
    clearTimer();
    const effectiveForce = force && (now() - lastForcedAt >= CLOUD_SKILL_FORCE_COOLDOWN_MS);
    if (effectiveForce) lastForcedAt = now();
    refreshing = true;
    void agents?.refresh().catch(() => {});
    const run = (async () => {
      let succeeded = false;
      try {
        catalog = { skills: await host.listSkills({ force: effectiveForce }, controller.signal) };
        for (const skill of catalog.skills) missingSkills.delete(skillId(skill));
        await readBodies(warmEntries().filter(skill => skill.digest && !contents.has(skill.digest)), false);
        await publish();
        succeeded = true;
      } catch {
      } finally {
        refreshing = false;
        if (!closed) {
          consecutiveFailures = succeeded ? 0 : consecutiveFailures + 1;
          if (pendingRefresh) {
            const nextForce = pendingForce;
            pendingRefresh = false;
            pendingForce = false;
            void refresh(nextForce);
          } else {
            scheduleNext();
          }
        }
      }
    })();
    inflightRefresh = run;
    return run;
  };

  const waitForRefresh = async (force: boolean) => {
    await refresh(force);
    while (!closed && (refreshing || pendingRefresh) && inflightRefresh) {
      await inflightRefresh;
    }
  };

  const use = async (ids: Iterable<string>) => {
    const requested = [...new Set(ids)];
    const registered = new Set(skills.map(skill => skill.id));
    const unknownCloudIds = requested.filter(
      id => id.startsWith(CLOUD_SKILL_ID_PREFIX) && !registered.has(id) && !isCachedMissing(id),
    );
    if (unknownCloudIds.length > 0) {
      await waitForRefresh(true);
      const refreshedRegistered = new Set(skills.map(skill => skill.id));
      for (const id of unknownCloudIds) {
        if (!refreshedRegistered.has(id)) rememberMissing(id);
      }
    }
    const currentRegistered = new Set(skills.map(skill => skill.id));
    const used = new Set(requested.filter(id => currentRegistered.has(id)));
    const entries = catalog.skills.filter(skill => used.has(skillId(skill)));
    if (entries.length === 0) return;
    try {
      await readBodies(entries, true);
      await ensureFolders(entries);
      for (const skill of entries) {
        const id = skillId(skill);
        warm.splice(0, warm.length, ...warm.filter(entry => entry !== id), id);
      }
      warm.splice(0, Math.max(0, warm.length - MAX_WARM_SKILLS));
      await publish();
    } catch {
    }
  };

  const ensureHooks = async () => {
    if (!promptHook && context.session) {
      promptHook = await context.session.hook("prompt", async event => {
        const attached = new Set((event.prompt.skills ?? []).map(skill => skill.id));
        const mentioned = skills.length === 0 ? [] : mentionedSkillIds(event.prompt.text, skills).filter(id => !attached.has(id));
        if (mentioned.length) event.prompt.skills = [...(event.prompt.skills ?? []), ...mentioned.map(id => ({ id }))];
        await use([...attached, ...mentioned]);
      });
    }
    if (!toolHook && context.tool) {
      toolHook = await context.tool.hook("execute.before", async event => {
        const id = skillToolId(event);
        if (id?.startsWith(CLOUD_SKILL_ID_PREFIX)) await use([id]);
      });
    }
  };

  if (context.event) {
    void (async () => {
      try {
        const events = context.event?.subscribe({ types: [...CLOUD_SKILL_REFRESH_EVENTS], signal: controller.signal });
        if (!events) return;
        for await (const event of events) {
          if (closed || controller.signal.aborted) break;
          if (isCloudMcpToolsChangedEvent(event)) void refresh(true);
        }
      } catch {
      }
    })();
  }

  await ensureHooks();
  void refresh(false);
  return async () => {
    closed = true;
    pendingRefresh = false;
    pendingForce = false;
    clearTimer();
    controller.abort();
    await agents?.dispose();
    skills = [];
    contents.clear();
    missingSkills.clear();
    await publishing.catch(() => {});
    await promptHook?.dispose();
    await toolHook?.dispose();
    await registration?.dispose();
  };
}
