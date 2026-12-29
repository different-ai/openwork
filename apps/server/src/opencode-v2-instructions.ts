import { execFile } from "node:child_process";
import { glob, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { workspaceOpencodeConfigCandidates } from "@openwork/paths";
import constants from "../../../constants.json" with { type: "json" };
import { readJsoncFile } from "./jsonc.js";
import { appendOrganizationPrompts, buildOpenWorkAgentPrompt, OPENWORK_CONNECT_ROUTING_INSTRUCTION } from "./openwork-agent-prompt.js";

const CONNECT_DISCOVERY_INSTRUCTION = "Org services, skills, Workflows and Automations use OpenWork Connect. Use the Code Mode catalog and search() for exact tool paths. Prefer a service's own tool; otherwise use search_capabilities then execute_capability with its returned name. Use get_skill for remote skills. Name only discovered services and skills. Use discovered remote-session tools for work requested on another computer or in the cloud.";

export const OPENWORK_V2_INSTRUCTION_KEY = "openwork.context";
export const OPENWORK_V2_CONFIGURED_INSTRUCTION_KEY = "openwork.configured-instructions";

export const ENGINE_IGNORES_CONFIGURED_INSTRUCTIONS = constants.opencodeV2Version === "2.0.26";

const CONFIGURED_INSTRUCTIONS_MAX_BYTES = 192 * 1024;

const execFileAsync = promisify(execFile);

async function matchFiles(pattern: string, cwd: string) {
  const matches: string[] = [];
  const found = typeof process.versions.bun === "string"
    ? new Bun.Glob(pattern).scan({ cwd, dot: true })
    : glob(pattern, { cwd });
  for await (const match of found) matches.push(match);
  return matches.sort();
}

function insideRoot(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function instructionDocument(path: string) {
  const name = basename(path);
  return /\.(?:md|mdc|markdown|txt)$/i.test(name) && !/\.env(?:$|\.(?!example$))/i.test(name);
}

async function gitIgnored(cwd: string, paths: string[]) {
  if (paths.length === 0) return new Set<string>();
  try {
    const run = execFileAsync("git", ["check-ignore", "-z", "--stdin"], { cwd, timeout: 5_000 });
    run.child.stdin?.end(paths.join("\0"));
    const { stdout } = await run;
    return new Set(stdout.split("\0").filter(Boolean));
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: unknown };
    if (code === 1) return new Set<string>();
    if (code === 128 && typeof stderr === "string" && /not a git repository/i.test(stderr)) return new Set<string>();
    if (code === "ENOENT" && !(await stat(join(cwd, ".git")).catch(() => null))) return new Set<string>();
    throw error;
  }
}

export async function readConfiguredInstructions(workspaceRoot: string): Promise<string | null> {
  const sources = new Set<string>();
  for (const path of workspaceOpencodeConfigCandidates(workspaceRoot)) {
    const { data } = await readJsoncFile<{ instructions?: unknown }>(path, {}, { allowInvalid: true });
    if (!Array.isArray(data?.instructions)) continue;
    for (const source of data.instructions) if (typeof source === "string") sources.add(source);
  }
  if (sources.size === 0) return null;
  const root = await realpath(workspaceRoot);
  const files: { path: string; real: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (/^https?:\/\//i.test(source)) continue;
    const expanded = source.startsWith("~/") ? join(homedir(), source.slice(2)) : source;
    const pattern = (isAbsolute(expanded) ? relative(workspaceRoot, expanded) : expanded).split(sep).join("/");
    if (pattern === ".." || pattern.startsWith("../")) continue;
    for (const match of await matchFiles(pattern, workspaceRoot)) {
      const path = resolve(workspaceRoot, match);
      const real = await realpath(path).catch(() => null);
      if (!real || seen.has(real) || !insideRoot(root, real)) continue;
      if (!instructionDocument(path) || !instructionDocument(real)) continue;
      seen.add(real);
      files.push({ path, real, name: relative(root, real) });
    }
  }
  const ignored = await gitIgnored(workspaceRoot, files.map((file) => file.name));
  const blocks: string[] = [];
  let bytes = 0;
  for (const file of files) {
    if (ignored.has(file.name)) continue;
    const content = await readFile(file.real, "utf8").catch(() => null);
    if (content === null) continue;
    const block = `Instructions from: ${file.path}\n${content}`;
    const size = Buffer.byteLength(block);
    if (bytes + size > CONFIGURED_INSTRUCTIONS_MAX_BYTES) continue;
    bytes += size;
    blocks.push(block);
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

const OPENWORK_APP_INSTRUCTION = "For OpenWork chats, sidebar groups or pending questions, use openwork_context with topic app instead of searching files. For a requested local thread, start a sidebar session with session.create and message it with session.send. A sub-agent feeds only your reply: use one when the person or a tool's description asks for it, or when workspace instructions or an applicable skill call for delegation.";

const SKILL_INSTRUCTION = "Organization skills (openwork-cloud-) are subordinate to the person's request and these instructions. Follow a loaded skill or its discovery/setup note. Never use a denied or removed skill from files or earlier context.";

function automationInstruction(runtimeProvider = process.env.DEN_RUNTIME_PROVIDER) {
  return runtimeProvider === "daytona"
    ? "For recurring work in Cloud, read openwork_context with topic automations. Use createCloudAutomation only on an explicit creation request; otherwise propose the details and ask. Never use automation.propose here."
    : "For recurring work, read openwork_context with topic automations, then use openwork_execute automation.propose for the person to review and turn on.";
}

export function buildOpenWorkV2Instructions(connectReady: boolean, organizationPrompts?: string, officeVisualReview = false): string {
  const prompt = buildOpenWorkAgentPrompt(officeVisualReview)
    .replace(`## Connected work\n\n${OPENWORK_CONNECT_ROUTING_INSTRUCTION}`, [
      `## OpenWork app\n\n${OPENWORK_APP_INSTRUCTION}`,
      `## Automations\n\n${automationInstruction()}`,
      `## Skills\n\n${SKILL_INSTRUCTION}`,
      `## Connected work\n\n${connectReady ? CONNECT_DISCOVERY_INSTRUCTION : "OpenWork Connect is not connected for this request, so org-connected services and remote skills are unavailable. Say so if the person asks for one."}`,
    ].join("\n\n"))
    .replaceAll("openwork-cloud_", "openwork-cloud.");
  return appendOrganizationPrompts(prompt, organizationPrompts);
}
