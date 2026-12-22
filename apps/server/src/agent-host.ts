import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { librarySkillFile, librarySkillMaxContentBytes, librarySkillTooLarge } from "@openwork/agent-rules/plugins/library-skills";
import type { AgentHost } from "@openwork/agent-rules/host";
import { z } from "zod";

const catalogSchema = z.object({
  skills: z.array(z.object({
    name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
    title: z.string().optional(),
    description: z.string(),
    url: z.string().startsWith("skill://").optional(),
    capability: z.string().regex(/^(?:skill:[^:]+|plugin:[^:]+:[^:]+)$/),
    pluginName: z.string().optional(),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/).optional(),
    setup: z.object({ status: z.string(), message: z.string() }).optional(),
    files: z.array(z.object({ path: z.string(), digest: z.string() })).optional(),
  })),
});
export type DesktopLibrarySkill = z.infer<typeof catalogSchema>["skills"][number];
const bodiesSchema = z.object({ contents: z.record(z.string(), z.string()) });
const folderSchema = z.object({ ok: z.literal(true), path: z.string().min(1) });
export const sha256Digest = (text: string | Uint8Array) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

type Dependencies = { url: string; token: string; fetcher?: typeof fetch };
type LibraryRequest =
  | { name: "openwork_skills"; input: { force?: true } }
  | { name: "openwork_skill_read"; input: { urls: string[]; use?: true } }
  | { name: "openwork_skill_folder"; input: { url: string } };

async function requestLibrary({ url, token, fetcher = globalThis.fetch }: Dependencies, body: LibraryRequest, signal: AbortSignal): Promise<unknown> {
  const response = await fetcher(url, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok ? await response.json() : null;
}

export async function readDesktopLibrarySkillBodies(deps: Dependencies, entries: readonly DesktopLibrarySkill[], use: boolean, signal: AbortSignal) {
  const loadable = entries.flatMap(skill => skill.url && skill.digest && !skill.setup ? [{ url: skill.url, digest: skill.digest }] : []);
  const verified = new Map<string, string>();
  if (!loadable.length) return verified;
  const input = { urls: loadable.map(skill => skill.url), ...(use ? { use: true as const } : {}) };
  const result = bodiesSchema.safeParse(await requestLibrary(deps, { name: "openwork_skill_read", input }, signal).catch(() => null));
  if (result.success) for (const { url, digest } of loadable) {
    const body = result.data.contents[url];
    if (body !== undefined && sha256Digest(body) === digest) verified.set(digest, body);
  }
  return verified;
}

export async function materializeDesktopLibrarySkillFolder(deps: Dependencies, url: string, signal: AbortSignal) {
  const result = folderSchema.safeParse(await requestLibrary(deps, { name: "openwork_skill_folder", input: { url } }, signal));
  return result.success ? result.data.path : null;
}

export function desktopAgentHost(deps: Dependencies) {
  const listSkills = async ({ query, force }: { query?: string; force?: boolean }, signal: AbortSignal) => {
    const value = await requestLibrary(deps, { name: "openwork_skills", input: force ? { force: true } : {} }, signal);
    if (value === null) throw new Error("Desktop Library is temporarily unavailable.");
    const { skills } = catalogSchema.parse(value);
    const match = query?.trim().toLowerCase();
    return match ? skills.filter(skill => [skill.name, skill.capability, skill.title, skill.description].some(text => text?.toLowerCase().includes(match))) : skills;
  };
  return {
    listSkills,
    async readSkill({ name, file }, signal) {
      const skills = await listSkills({}, signal);
      const skill = skills.find(entry => entry.capability === name) ?? skills.find(entry => entry.name === name);
      if (!skill?.url || !skill.digest || skill.setup) return null;
      const body = (await readDesktopLibrarySkillBodies(deps, [skill], true, signal)).get(skill.digest);
      signal.throwIfAborted();
      if (body === undefined) return null;
      if (file === undefined) return { name: skill.name, content: body };
      const entry = librarySkillFile.safeParse(file).success && skill.files?.find(entry => entry.path === file);
      if (!entry) return null;
      const folder = await materializeDesktopLibrarySkillFolder(deps, skill.url, signal);
      if (!folder) return null;
      signal.throwIfAborted();
      const handle = await open(join(dirname(folder), file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
      if (!handle) return null;
      try {
        if (!(await handle.stat()).isFile()) return null;
        const bytes = new Uint8Array(librarySkillMaxContentBytes + 1);
        let length = 0;
        while (length < bytes.length) {
          signal.throwIfAborted();
          const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > librarySkillMaxContentBytes) throw new Error(librarySkillTooLarge);
        const content = bytes.subarray(0, length);
        if (sha256Digest(content) !== entry.digest) return null;
        try { return { name: skill.name, content: new TextDecoder("utf-8", { fatal: true }).decode(content) }; }
        catch { return null; }
      } finally {
        await handle.close();
      }
    },
  } satisfies AgentHost;
}
