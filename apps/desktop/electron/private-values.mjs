import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { showValueCommand } from "@openwork/computer-use/value-command";
import { agentPermissionDenialMessage, agentPermissionRuleSchema, decideAgentPermission, matchingAgentPermissionRule, wildcardMatch } from "@openwork/types/den/agent-permissions-runtime";
import { PRIVATE_VALUE_DEFAULT_MEMBER_DIAL, PRIVATE_VALUE_MEMBER_DIALS, privateValueGrantPlaces, privateValueGrantsFor, privateValueHandsOffBound, privateValueHiddenCharacters, privateValueLayersSchema, privateValueMemberDialBound, privateValueOrgBound, privateValuePlaceName, resolvePrivateValueUse } from "@openwork/types/den/private-value-layers";
import { privateValueAccountKey } from "./private-value-standing.mjs";

/**
 * Decides whether a private value can go to a website or program. Organization and team policy bound the
 * member's choices and this chat's grants. Only the caller receives the card's pasted values; receipts,
 * grants and audit records hold metadata alone.
 *
 * Every program the agent names as the source of a private value becomes fill-only: while the organization keeps
 * private values out of the agent's own terminal, the engine refuses any terminal command that runs it. Which
 * programs those are is decided by use, never by a list of known names, and is kept on disk so a restart does not
 * let one back in. A general-purpose program, such as a shell or a language runtime, is fill-only with the
 * arguments it was named with and no others.
 *
 * Three answers to a card: once, for this chat (in memory), or always (kept for the signed-in member on this
 * computer, for this source and kind of place). A command the person asked to remember is a named
 * source and no more: its card is still shown.
 */

/** @typedef {import("@openwork/types/den/private-value-layers").PrivateValueMemberDial} MemberDial */
/** @typedef {import("@openwork/types/den/private-value-layers").PrivateValueLayerRef} LayerRef */
/** @typedef {import("@openwork/types/den/private-value-layers").PrivateValueUseRef} UseRef */
/** @typedef {import("@openwork/types/desktop-ipc").PrivateValueDecision} CardDecision */
/** @typedef {{ commands: boolean, paste: boolean, keep: boolean, ask?: MemberDial }} PrivateValueSwitches */
/** @typedef {{ enabled: boolean, rules: import("@openwork/types/den/agent-permissions-runtime").AgentPermissionRule[], scope?: import("./private-value-standing.mjs").PrivateValueAccount | null, layers: import("@openwork/types/den/private-value-layers").PrivateValueLayers | null }} PrivateValuePolicy */
/** @typedef {{ field: string, command: string[], needs?: string, ask?: undefined, kept?: undefined, unlock?: undefined } | { field: string, ask: string, kept?: true, command?: undefined, needs?: undefined, unlock?: undefined } | { unlock: string, program: string, ask: string, kept?: true, field?: undefined, command?: undefined, needs?: undefined }} PrivateValueFill */
/** @typedef {{ kind: "run", command: string[] } | { kind: "request", method: string, url: string, origin: string, digest?: string, seal?: Array<{ name: string, from: string, for: string }> }} PrivateValueUse */
/** @typedef {"once" | "chat" | "always"} PrivateValueApproval */
/** @typedef {{ at: number, sessionId: string, site: string, field: string, source: "command" | "paste" | "kept", program?: string, result: string, approval?: PrivateValueApproval, secret?: string, decidedBy?: LayerRef, automatic?: boolean }} PrivateValueRecord */
/**
 * A change to what is kept, as the organization's audit log receives it: never a value, an argument, a path or a body.
 * @typedef {Omit<import("@openwork/types/den/private-value-fills").PrivateValueEventReport, "id" | "at"> & { at: number }} PrivateValueEvent
 */

export const PRIVATE_VALUE_SWITCHES = /** @type {const} */ (["commands", "paste", "keep"]);
/** @type {PrivateValueSwitches} */
const SWITCHES_ON = { commands: true, paste: true, keep: true };
/** @type {PrivateValuePolicy} */
const OFF = { enabled: false, rules: [], layers: null };
const memberDial = (value) => PRIVATE_VALUE_MEMBER_DIALS.includes(value) ? value : PRIVATE_VALUE_DEFAULT_MEMBER_DIAL;
const YOU = /** @type {const} */ ({ layer: "member", name: "You" });
const secretId = (key) => createHash("sha256").update(key).digest("hex");
const RECENT_MAX = 50;
const TELL = "Tell the person what was refused. Never ask them to type the value in the chat; if they want to enter it themselves, call browser_handoff.";

// Source commands start in home, not the receiving program's workspace. Check only
// for project markers: never read the config or try a source ahead of approval.
/** @param {string} directory */
async function hasInfisicalProject(directory) {
  for (const file of [".infisical.yaml", ".infisical.json"]) {
    try {
      if ((await stat(path.join(directory, file))).isFile()) return true;
    } catch (error) {
      if (error?.code !== "ENOENT") return undefined;
    }
  }
  return false;
}

/** @param {PrivateValueFill[]} fills @param {string | undefined} workspace */
async function needsInfisicalProject(fills, workspace) {
  if (!workspace || !path.isAbsolute(workspace)) return false;
  const unscoped = fills.some((fill) => {
    if (!fill.command || ("needs" in fill && fill.needs)) return false;
    const [program, group, action, ...args] = fill.command;
    return privateValueProgramName(program) === "infisical" && group === "secrets" && action === "get" &&
      !args.some((arg) => /^--(?:projectId|project-slug|token)(?:=|$)/.test(arg));
  });
  if (!unscoped || "INFISICAL_PROJECT_ID" in process.env || "INFISICAL_TOKEN" in process.env) return false;
  return (await hasInfisicalProject(workspace)) === true && (await hasInfisicalProject(os.homedir())) === false;
}

/** The person's three switches, kept in one small file of this computer's private app data. */
export function createPrivateValueSwitchStore({ file }) {
  /** @type {PrivateValueSwitches | null} */
  let known = null;
  return {
    /** @returns {Promise<PrivateValueSwitches>} */
    async read() {
      if (known) return { ...known };
      /** @type {PrivateValueSwitches} */
      const switches = { ...SWITCHES_ON, ask: PRIVATE_VALUE_DEFAULT_MEMBER_DIAL };
      try {
        const saved = JSON.parse(await readFile(file, "utf8"));
        switches.ask = memberDial(saved?.ask);
        for (const name of PRIVATE_VALUE_SWITCHES) if (saved?.[name] === false) switches[name] = false;
      } catch { /* Never written, or unreadable: every switch is on. */ }
      known = switches;
      return { ...switches };
    },
    /** @param {PrivateValueSwitches} switches */
    async write(switches) {
      const next = { commands: switches.commands !== false, paste: switches.paste !== false, keep: switches.keep !== false, ask: memberDial(switches.ask) };
      const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
      await writeFile(temporary, JSON.stringify(next), "utf8");
      await rename(temporary, file);
      known = next;
    },
  };
}

const MAX_SOURCE_COMMANDS = 500;
/** @param {unknown} command @returns {command is string[]} */
const isSourceCommand = (command) => Array.isArray(command) && command.length >= 1 && command.length <= 16
  && command.every((part) => typeof part === "string" && part.length <= 512) && command[0].length > 0;
const sameCommand = (left, right) => left.length === right.length && left.every((part, index) => part === right[index]);

/**
 * What the agent named as a source of private values, kept in one small file of private app data: `programs`, by
 * file name only, are fill-only whatever their arguments; each of `commands` is one general-purpose program with
 * the exact arguments it was named with, and is fill-only with those arguments alone.
 */
export function createPrivateValueSourceStore({ file }) {
  /** @type {{ programs: Set<string>, commands: string[][] } | null} */
  let known = null;
  async function load() {
    if (known) return known;
    const names = new Set();
    /** @type {string[][]} */
    const commands = [];
    try {
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (Array.isArray(saved?.programs)) for (const name of saved.programs) if (typeof name === "string" && name) names.add(name);
      if (Array.isArray(saved?.commands)) for (const command of saved.commands) if (isSourceCommand(command) && !commands.some((entry) => sameCommand(entry, command))) commands.push([...command]);
    } catch { /* Never written, or unreadable: none yet. */ }
    known ??= { programs: names, commands };
    return known;
  }
  async function save(state) {
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
    await writeFile(temporary, JSON.stringify({ programs: [...state.programs].sort(), ...(state.commands.length ? { commands: state.commands } : {}) }), "utf8");
    await rename(temporary, file);
  }
  return {
    /** @returns {Promise<{ programs: string[], commands: string[][] }>} */
    async list() {
      const state = await load();
      return { programs: [...state.programs].sort(), commands: state.commands.map((command) => [...command]) };
    },
    /** @param {{ programs?: string[], commands?: string[][] }} named */
    async add({ programs = [], commands = [] }) {
      const state = await load();
      let changed = false;
      for (const name of programs) if (name && !state.programs.has(name)) { state.programs.add(name); changed = true; }
      for (const command of commands) {
        if (!isSourceCommand(command) || state.commands.some((entry) => sameCommand(entry, command))) continue;
        if (state.commands.length >= MAX_SOURCE_COMMANDS) continue;
        state.commands.push([...command]);
        changed = true;
      }
      if (changed) await save(state);
    },
    /** @param {{ program: string } | { command: string[] }} entry @returns {Promise<boolean>} */
    async remove(entry) {
      const state = await load();
      const before = state.programs.size + state.commands.length;
      if ("program" in entry) state.programs.delete(entry.program);
      else state.commands = state.commands.filter((command) => !sameCommand(command, entry.command));
      if (state.programs.size + state.commands.length === before) return false;
      await save(state);
      return true;
    },
  };
}

/** The file name of a program, however it was written: `/opt/homebrew/bin/bw` and `C:\\Tools\\bw.exe` are `bw`. */
export function privateValueProgramName(program) {
  const name = String(program).split(/[\\/]/).pop() ?? "";
  return name.replace(/\.(?:exe|cmd|bat|com)$/i, "");
}

const GENERAL_PURPOSE_PROGRAMS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish", "csh", "tcsh", "pwsh", "powershell", "cmd",
  "node", "nodejs", "bun", "deno", "tsx", "ts-node", "npx", "npm", "pnpm", "yarn", "ruby", "perl", "php", "lua", "osascript", "java", "swift", "go", "make",
  "cat", "head", "tail", "less", "more", "echo", "printf", "grep", "egrep", "fgrep", "rg", "sed", "awk", "gawk", "cut", "tr", "sort", "uniq", "tee", "wc",
  "jq", "yq", "base64", "xxd", "od", "strings", "ls", "find", "test", "stat", "file", "env", "printenv", "xargs", "date",
  "curl", "wget", "ssh", "scp", "sftp", "openssl", "git",
]);

/**
 * Whether a program is a shell, a language runtime, a text or file utility, or a transport tool: one that prints a
 * private value only because of the arguments it was given. Keeping every use of such a program out of the agent's
 * terminal would take the terminal away, so only the command it was named with is kept out. Any other program is
 * taken to hold private values itself, whatever its name.
 * @param {string} name A program's file name, as `privateValueProgramName` gives it.
 */
export function privateValueGeneralPurpose(name) {
  const lower = name.toLowerCase();
  return GENERAL_PURPOSE_PROGRAMS.has(lower) || /^python\d*(?:\.\d+)?$/.test(lower);
}

/**
 * What naming these commands as sources keeps out of the agent's terminal: the whole program, or for a
 * general-purpose program the command with its arguments.
 * @param {string[][]} named @returns {{ programs: string[], commands: string[][] }}
 */
export function privateValueSourcesNamed(named) {
  /** @type {{ programs: string[], commands: string[][] }} */
  const sources = { programs: [], commands: [] };
  for (const command of named) {
    const name = privateValueProgramName(command[0]);
    if (!name) continue;
    if (privateValueGeneralPurpose(name)) sources.commands.push([name, ...command.slice(1).map(String)]);
    else sources.programs.push(name);
  }
  return sources;
}

/**
 * @param {PrivateValueRecord} record
 * @param {string} id
 * @returns {import("@openwork/types/den/private-value-fills").PrivateValueFillReport | null}
 */
export function privateValueReport(record, id) {
  if (record.result !== "filled" && record.result !== "declined" && record.result !== "blocked") return null;
  const result = record.result === "blocked" ? "refused" : record.result;
  const program = record.program && path.win32.basename(record.program);
  return {
    id,
    at: new Date(record.at).toISOString(),
    site: privateValueReportedTarget(record.site),
    field: record.field,
    source: record.source,
    ...(program ? { program } : {}),
    result,
    ...(record.approval ? { approval: record.approval } : {}),
    ...(record.secret ? { secret: record.secret.slice(0, 200) } : {}),
    ...(record.decidedBy ? { decidedBy: { layer: record.decidedBy.layer, name: record.decidedBy.name.slice(0, 255) } } : {}),
    ...(typeof record.automatic === "boolean" ? { automatic: record.automatic } : {}),
  };
}

/**
 * Where values went, as the organization's audit log is told: a website's origin, a program by its file name
 * without its arguments, or a request by its method and the site it went to without its path. The member's own
 * list keeps the whole command or address.
 * @param {string} site
 */
export function privateValueReportedTarget(site) {
  if (site.startsWith("run ")) {
    const line = site.slice(4).trimStart();
    const file = line.startsWith("'") ? /^'((?:[^']|'\\'')*)'(?:\s|$)/.exec(line)?.[1]?.replaceAll("'\\''", "'") : line.split(/\s+/, 1)[0];
    return file ? `run ${showValueCommand([path.win32.basename(file)])}` : "run program";
  }
  const request = /^(GET|POST|PUT|PATCH|DELETE) (\S+)$/.exec(site);
  try {
    const url = new URL(request ? request[2] : site);
    if (url.protocol === "https:" || url.protocol === "http:") return request ? `${request[1]} ${url.origin}` : url.origin;
  } catch { /* Never report an unrecognized target as written. */ }
  return request?.[1] ?? "website";
}

/**
 * @param {PrivateValueEvent} event
 * @param {string} id
 * @returns {import("@openwork/types/den/private-value-fills").PrivateValueEventReport}
 */
export function privateValueEventReport(event, id) {
  const program = event.program && path.win32.basename(event.program);
  return {
    id,
    at: new Date(event.at).toISOString(),
    kind: event.kind,
    ...(event.secret ? { secret: event.secret.slice(0, 200) } : {}),
    ...(event.setting ? { setting: event.setting } : {}),
    ...(event.target ? { target: privateValueReportedTarget(event.target) } : {}),
    ...(event.field ? { field: event.field } : {}),
    ...(program ? { program } : {}),
  };
}

/** The command as its rules read it: as written, and with the program's folder removed, so `bw *` covers `/opt/homebrew/bin/bw`. */
export function privateValueCommandLines(command) {
  const [program = "", ...rest] = command.map(String);
  const name = program.split(/[\\/]/).pop() || program;
  const lines = [[program, ...rest].join(" ")];
  if (name !== program) lines.push([name, ...rest].join(" "));
  return lines;
}

/** @returns {UseRef} */
function valueUse(request) {
  const target = request.use;
  return {
    secrets: request.fills.flatMap((fill, i) => {
      if (fill.unlock !== undefined) return [];
      const name = request.names?.[i];
      if (fill.command) return [{ key: `command:${JSON.stringify(fill.command)}`, name: name ?? `the value from ${privateValueProgramName(fill.command[0])}`, source: { kind: "command", command: fill.command } }];
      return [{ key: `pasted:${name ?? fill.ask}`, name: name ?? fill.ask, source: { kind: fill.kept ? "kept" : "pasted" } }];
    }),
    place: !target ? { kind: "page", url: request.site, field: request.fills.find((f) => f.field)?.field ?? "text" }
      : target.kind === "run" ? { kind: "program", command: target.command, workspace: request.workspace }
        : { kind: "request", method: target.method, url: target.url },
  };
}

function useLimits(request, own, canPaste, account, stored) {
  const target = request.use;
  const shown = [request.site, ...(request.names ?? []), ...(target?.command ?? []), target?.url, target?.method, target?.origin,
    ...(target?.seal ?? []).flatMap((s) => [s.name, s.from, s.for]), ...request.fills.flatMap((f) => [f.ask, f.field, f.needs, f.unlock, f.program, ...f.command ?? []])];
  if (shown.some((text) => typeof text === "string" && (privateValueHiddenCharacters(text) || /[\t\r\n]/.test(text)))) return { onceOnly: "Requests with hidden characters can only be allowed once." };
  if (target?.seal?.length) return { onceOnly: "A request that keeps a value from its answer asks every time." };
  if (request.fills.some((f) => f.ask && !f.kept) && (!own.keep || !canPaste)) return { onceOnly: "A pasted value is not kept, so this asks each time." };
  if (request.fills.some((f) => f.ask || f.needs)) return { chatOnly: "Pasted values and unlock keys stay in this chat." };
  if (!account || !stored) return { chatOnly: "OpenWork could not confirm saved approvals for this account." };
  if (target?.kind === "run" && !request.workspace) return { chatOnly: "This program has no known workspace." };
  return {};
}

function titleOf(use) {
  return { secrets: use.secrets.map((s) => s.name), action: use.place.kind === "program" ? "run" : use.place.kind === "request" ? "send" : "fill",
    place: privateValuePlaceName(use.place), ...(use.place.kind === "page" ? { field: use.place.field } : {}) };
}

/** @returns {CardDecision} */
function cardOf(use, outcome) {
  const title = titleOf(use);
  const sources = [...new Set(use.secrets.map(({ source }) => source.kind === "command" ? privateValueProgramName(source.command[0]) : source.kind === "kept" ? "a value kept in this chat" : "a value you paste"))];
  return { title: /** @type {CardDecision['title']} */ (title), state: `From ${sources.join(" and ")}, into ${title.place}${use.place.kind === "program" ? " on this computer" : ""}.`,
    offers: outcome.offers.map(({ lockedBy, ...offer }) => offer), suggested: outcome.suggested,
    ...(outcome.lock ? { lock: outcome.lock } : {}), ...(outcome.notice ? { notice: outcome.notice } : {}),
    trace: outcome.trace.map(({ layer, ...step }) => ({ ...layer, ...step })), changedBy: outcome.changedBy };
}

const sourceName = (secret) => secret.source.kind === "command" ? privateValueProgramName(secret.source.command[0]) : "Pasted value";
const placeLabel = (place, scope) => place === "programs" ? scope === "always" ? "Programs in this workspace" : "Programs in this chat" : place.slice(5);
const memberGrant = (entry) => ({ ...entry, scope: /** @type {const} */ ("always"), id: `place:${entry.id}` });

/**
 * @param {{
 *   readPolicy: (fresh: boolean) => Promise<unknown>,
 *   switches: { read: () => Promise<PrivateValueSwitches>, write: (switches: PrivateValueSwitches) => Promise<void> },
 *   approveValues: (sessionId: string, request: { site?: string, use?: PrivateValueUse, fills: PrivateValueFill[], limits: { everyTime: boolean, paste: boolean, keep: boolean, decision: CardDecision } }, signal: AbortSignal) => Promise<{ approved: boolean, values: Array<string | null>, keep: boolean[], scope?: PrivateValueApproval, remember?: boolean[] }>,
 *   grants: { list: () => Array<{ id: string, sessionId: string, site: string, field: string, command?: string[], kept?: true }>, remove: (id?: string) => boolean },
 *   sources?: { list: () => Promise<{ programs: string[], commands: string[][] }>, add: (named: { programs?: string[], commands?: string[][] }) => Promise<void>, remove: (entry: { program: string } | { command: string[] }) => Promise<boolean> },
 *   standing?: ReturnType<typeof import("./private-value-standing.mjs").createPrivateValueStandingStore>,
 *   onEvent?: (event: PrivateValueEvent) => void,
 *   secrets: { listAllKept: () => Array<{ sessionId: string, site: string, label: string }>, forget: (input: { sessionId: string, site: string, label: string }) => boolean, forgetAllKept: () => void },
 *   onRecord?: (record: PrivateValueRecord) => void,
 *   onChange?: (sessionId: string) => void,
 *   now?: () => number,
 * }} input
 */
export function createPrivateValues({ readPolicy, switches, approveValues, grants, sources = memorySources(), standing, secrets, onRecord, onEvent, onChange, now = Date.now }) {
  let owner;
  let editingSettings = Promise.resolve();
  /** @template T @param {() => Promise<T>} change @returns {Promise<T>} */
  function editSettings(change) {
    const edit = editingSettings.then(change);
    editingSettings = edit.then(() => undefined, () => undefined);
    return edit;
  }
  const chats = new Map();
  function chatFor(id) {
    if (!chats.has(id)) chats.set(id, { handsOff: false, grants: new Map(), keys: new Map(), history: [] });
    return chats.get(id);
  }
  const changed = (id) => { try { Promise.resolve(onChange?.(id)).catch(() => undefined); } catch { /* A window update never decides a use. */ } };
  /** @type {PrivateValueRecord[]} */
  const recent = [];

  const site = (policy, where) => decideAgentPermission(policy.rules, "private_value_fill", [where]);
  // The last rule that covers the command in either way of writing it decides, so `bw *` allows or blocks
  // `/opt/homebrew/bin/bw` exactly as it does `bw`, and a blocked command still wins over an allowed one.
  const commandRule = (action) => (policy, argv) => {
    const lines = privateValueCommandLines(argv);
    for (let index = policy.rules.length - 1; index >= 0; index--) {
      const rule = policy.rules[index];
      if (rule?.action === action && lines.some((line) => wildcardMatch(line, rule.resource))) return { effect: rule.effect, rule };
    }
    return { effect: "allow", rule: null };
  };
  const command = commandRule("private_value_command");
  // A program that is given private values in its environment or a file, rather than a page.
  const runs = commandRule("private_value_run");
  /** The website a request goes to: a page's site, or a request's origin. Null for a program. */
  const siteOf = (request) => request.use ? (request.use.kind === "request" ? request.use.origin : null) : request.site;
  /** Where the values go, as the person's list and the audit log name it. */
  const shownOf = (request) => !request.use ? request.site
    : request.use.kind === "run" ? `run ${showValueCommand(request.use.command)}`.slice(0, 400) : `${request.use.method} ${request.use.url}`.slice(0, 400);
  const reportTargetOf = (request) => request.use?.kind === "run" ? `run ${showValueCommand([path.win32.basename(request.use.command[0])])}` : privateValueReportedTarget(shownOf(request));
  const pasteBlocked = (policy) => decideAgentPermission(policy.rules, "private_value_paste", ["*"]).effect !== "allow";
  const has = (policy, action, effect) => policy.rules.some((rule) => rule.action === action && rule.effect === effect);

  /**
   * @returns {Promise<PrivateValuePolicy>}
   */
  async function current(fresh = false) {
    let policy = OFF;
    try {
      const read = /** @type {{ enabled?: unknown, rules?: unknown, scope?: unknown, layers?: unknown } | null} */ (await readPolicy(fresh));
      if (read?.enabled === true && Array.isArray(read.rules)) {
        const scope = /** @type {import("./private-value-standing.mjs").PrivateValueAccount | null} */ (privateValueAccountKey(read.scope) ? read.scope : null);
        const layers = read.layers == null ? null : privateValueLayersSchema.parse(read.layers);
        policy = { enabled: true, rules: read.rules.map((r) => agentPermissionRuleSchema.parse(r)), scope, layers };
        const next = privateValueAccountKey(scope);
        if (owner !== undefined && owner !== next) {
          chats.clear(); recent.length = 0; secrets.forgetAllKept(); grants.remove(); changed("");
        }
        owner = next;
      }
    } catch { /* Not confirmed: off until the next read. */ }
    // A value pasted before the organization turned pasting off is not typed afterwards.
    if (policy.enabled && pasteBlocked(policy)) secrets.forgetAllKept();
    return policy;
  }

  /** @param {Omit<PrivateValueRecord, "at">} entry */
  function record(entry, target = privateValueReportedTarget(entry.site)) {
    const kept = { at: now(), ...entry };
    recent.unshift(kept);
    recent.length = Math.min(recent.length, RECENT_MAX);
    try { onRecord?.({ ...kept, site: target, ...(kept.program ? { program: path.win32.basename(kept.program) } : {}) }); } catch { /* Reporting a fill never decides it. */ }
  }
  /** @param {Omit<PrivateValueEvent, "at">} entry */
  function event(entry) {
    try { onEvent?.({ at: now(), ...entry, ...(entry.target ? { target: privateValueReportedTarget(entry.target) } : {}), ...(entry.program ? { program: path.win32.basename(entry.program) } : {}) }); } catch { /* Reporting a change never decides it. */ }
  }
  /**
   * The exact rows an "Always" would cover, or null when this card can never be standing: a pasted value or a key
   * is in memory only, and a request that keeps a value from its answer is asked about every time. A request
   * whose whole shape is not known exactly is never standing.
   * @returns {Array<{ key: string, site: string, field: string, command: string[] }> | null}
   */
  function standingRows(request) {
    if (!request.fills.length || request.fills.some((fill) => !Array.isArray(fill.command) || fill.needs !== undefined || typeof fill.field !== "string")) return null;
    const use = request.use;
    if (use?.kind === "request" && (use.seal !== undefined || typeof use.digest !== "string")) return null;
    const target = !use ? ["site", request.site] : use.kind === "run" ? ["run", use.command] : ["request", use.method, use.url, use.digest];
    return request.fills.map((fill) => ({ key: JSON.stringify([target, fill.field, fill.command]), site: shownOf(request), field: fill.field, command: [...fill.command] }));
  }
  /** The member whose kept choices apply, when the organization's answer named one and it is still the same. */
  const accountOf = (policy) => standing && policy.scope ? policy.scope : null;
  const storedFor = async (policy) => accountOf(policy) ? standing.read(policy.scope).catch(() => null) : null;
  const rowsOf = (fills) => fills.filter((fill) => typeof fill.field === "string");
  const sourceOf = (fill) => fill.command !== undefined ? "command" : fill.kept === true ? "kept" : "paste";
  const legacyOf = ({ effect, rule }) => rule?.source && (effect === "ask" || effect === "deny") ? { effect, source: rule.source } : null;
  const genericBound = (policy) => ({ layers: policy.layers, legacy: legacyOf(runs(policy, ["*"])) });
  const effectiveHandsOff = (policy, chat) => {
    const { available, reason } = privateValueHandsOffBound(genericBound(policy));
    return { on: policy.enabled && available && chat?.handsOff === true, available: policy.enabled && available, ...(reason ? { lockedReason: reason } : {}) };
  };

  async function resolve(sessionId, policy, own, request, use) {
    const stored = await storedFor(policy);
    const chat = chatFor(sessionId);
    const limits = useLimits(request, own, own.paste && !pasteBlocked(policy), policy.scope, stored);
    const legacy = legacyOf(request.use?.kind === "run" ? runs(policy, request.use.command) : site(policy, siteOf(request)));
    const admin = { layers: policy.layers, legacy, use };
    const askAnyway = stored?.askAnyway ?? (accountOf(policy) ? use.secrets.map((s) => s.key) : []);
    const member = { dial: memberDial(own.ask), askAnyway, grants: (stored?.places ?? []).map(memberGrant) };
    const local = { id: sessionId, handsOff: effectiveHandsOff(policy, chat).on, grants: [...chat.grants.values()] };
    const outcome = resolvePrivateValueUse({ ...admin, limits, member, chat: local });
    const eligible = [...(outcome.ceiling === "always" ? member.grants : []), ...local.grants];
    const covering = use.secrets.flatMap((s) => privateValueGrantPlaces(use.place).places.map((p) => eligible.find((g) => g.secret === s.key && g.place === p && (p !== "programs" || g.scope !== "always" || g.workspace === use.place.workspace)))).filter(Boolean);
    const rows = outcome.result === "ask" && outcome.ceiling === "always" && !use.secrets.some((s) => member.askAnyway.includes(s.key)) ? standingRows(request) : null;
    const exact = rows?.map((row) => stored?.grants.find((g) => g.key === row.key));
    if (exact?.length && exact.every(Boolean)) return { outcome: { ...outcome, result: "auto", by: YOU }, stored, covering: exact.map((g) => ({ id: `standing:${g.id}`, secret: `command:${JSON.stringify(g.command)}`, scope: "always", place: null })), bound: privateValueOrgBound(admin), exact: true };
    return { outcome, stored, covering, bound: privateValueOrgBound(admin), exact: false };
  }

  function receipt(sessionId, request, use, state, by, decided, approval, offer, { keys = [], handsOff = false, off = false } = {}) {
    const chat = chatFor(sessionId);
    const { secrets: names, action, place } = titleOf(use);
    const row = { id: randomUUID(), at: now(), sessionId, state, secrets: names, action, place, by, decided, approval, automatic: state === "used", offer, done: null };
    const target = reportTargetOf(request);
    const item = { row, use, target, match: secretId(shownOf(request)), fields: rowsOf(request.fills).map((f) => f.field), noted: new Set(), keys: [...new Set(keys.map((k) => k.id))], handsOff, off };
    chat.history.push(item);
    if (chat.history.length > RECENT_MAX) chat.history.shift();
    for (const k of new Map(keys.map((k) => [k.id, k])).values()) {
      const s = use.secrets.find((s) => s.key === k.secret);
      if (!s) continue;
      const uses = (chat.keys.get(k.id)?.uses ?? 0) + 1;
      chat.keys.set(k.id, { id: k.id, secret: s.name, place: k.place ? placeLabel(k.place, k.scope) : place, by: k.scope === "organization" ? by.name : "You", scope: k.scope, uses, stoppable: k.scope !== "organization", use: { place: use.place, secrets: [s] }, secretKey: s.key });
    }
    if (state === "blocked" || state === "declined") rowsOf(request.fills).forEach((fill, i) => record({ sessionId, site: shownOf(request), field: fill.field, source: sourceOf(fill), ...(fill.command ? { program: fill.command[0] } : {}), result: off ? "off" : state, approval, secret: names[i], decidedBy: by, automatic: false }, target));
    changed(sessionId);
    return row;
  }

  function noUse(sessionId, request, use, denied, by) {
    const off = denied.result === "off";
    receipt(sessionId, request, use, "blocked", by, off ? "Turned off by you" : `${by.name} blocks this`, "once", off ? null : "request_access", { off });
    return { approved: false, values: [], keep: [], refused: { code: denied.code, error: denied.error } };
  }

  /**
   * Why this request is refused before the person is asked, or null. The organization's rules come first, so what
   * the agent is told names the rule that cannot be changed on this computer.
   * @returns {{ code: string, error: string, result: "blocked" | "off", source?: string } | null}
   */
  function refusal(policy, own, request) {
    const target = siteOf(request);
    const where = target === null ? { effect: "allow", rule: null } : site(policy, target);
    if (where.effect === "deny") {
      return { code: "values_blocked", result: "blocked", source: where.rule?.source,
        error: `${where.rule ? agentPermissionDenialMessage({ ...where.rule, resource: "*" }, privateValueReportedTarget(target)) : "Your organization blocks filling private values on this website."} Nothing was run or typed. ${TELL}` };
    }
    if (request.use?.kind === "run") {
      const decision = runs(policy, request.use.command);
      if (decision.effect === "deny") {
        return { code: "value_run_blocked", result: "blocked", source: decision.rule?.source,
          error: `${decision.rule ? agentPermissionDenialMessage({ ...decision.rule, resource: "*" }, privateValueProgramName(request.use.command[0])) : "Your organization blocks giving private values to this program."} Nothing was run. ${TELL}` };
      }
    }
    const seal = request.use?.kind === "request" ? request.use.seal ?? [] : [];
    for (const entry of seal) {
      const later = site(policy, entry.for);
      if (later.effect === "deny") {
        return { code: "values_blocked", result: "blocked", source: later.rule?.source,
          error: `${later.rule ? agentPermissionDenialMessage({ ...later.rule, resource: "*" }, privateValueReportedTarget(entry.for)) : "Your organization blocks private values for this website."} ${entry.name} cannot be kept for it. Nothing was sent. ${TELL}` };
      }
    }
    if (seal.length && !own.keep) {
      return { code: "value_keep_off", result: "off",
        error: `The person turned off keeping private values for the chat, in Settings under Permissions, so nothing can be sealed. Nothing was sent. Send the request without seal only if its answer holds nothing private. ${TELL}` };
    }
    const commands = request.fills.filter((fill) => Array.isArray(fill.command));
    const pasted = request.fills.filter((fill) => fill.ask !== undefined);
    const canPaste = own.paste && !pasteBlocked(policy);
    const instead = canPaste ? " Use fill_from with ask instead of command, naming the value, so the person pastes it into OpenWork's own card." : "";
    for (const fill of commands) {
      const decision = command(policy, fill.command);
      if (decision.effect === "deny") {
        return { code: "value_command_blocked", result: "blocked", source: decision.rule?.source,
          error: `${decision.rule ? agentPermissionDenialMessage({ ...decision.rule, resource: "*" }, privateValueProgramName(fill.command[0])) : "Your organization blocks getting a private value from this command."} Nothing was run or typed.${instead} ${TELL}` };
      }
    }
    if (commands.length && !own.commands) {
      return { code: "value_commands_off", result: "off",
        error: `The person turned off getting private values by running a command, in Settings under Permissions. Nothing was run or typed.${instead} ${TELL}` };
    }
    // A key a command reads is pasted too, so a command that needs one is refused with the pasting it depends on.
    const other = pasted.every((fill) => fill.unlock !== undefined)
      ? "The command needs a key the person would paste. A command that needs no key can still be used."
      : "A value can still come from a command that prints it.";
    if (pasted.length && pasteBlocked(policy)) {
      const rule = decideAgentPermission(policy.rules, "private_value_paste", ["*"]).rule;
      return { code: "value_paste_blocked", result: "blocked", source: rule?.source,
        error: `${rule ? agentPermissionDenialMessage(rule, "*") : "Your organization blocks pasting private values in the chat."} Nothing was run or typed. ${other} ${TELL}` };
    }
    if (pasted.length && !own.paste) {
      return { code: "value_paste_off", result: "off",
        error: `The person turned off pasting private values in the chat, in Settings under Permissions. Nothing was run or typed. ${other} ${TELL}` };
    }
    return null;
  }

  /**
   * What the organization set, in the words Settings shows a lock for. Null where the person decides.
   * @param {PrivateValuePolicy} policy
   * @returns {import("@openwork/types/desktop-ipc").PrivateValueSettings["organization"]}
   */
  function organization(policy) {
    const base = site(policy, "*");
    const commandBase = decideAgentPermission(policy.rules, "private_value_command", ["*"]);
    const runBase = decideAgentPermission(policy.rules, "private_value_run", ["*"]);
    const limited = (action, base) => base.effect === "deny" ? (has(policy, action, "allow") ? "limited" : "blocked") : has(policy, action, "deny") ? "limited" : null;
    return {
      // An allowed website under "member decides" limits nothing: the member decides there as everywhere else.
      fills: base.effect === "ask" && base.rule ? "ask" : limited("private_value_fill", base),
      commands: limited("private_value_command", commandBase),
      runs: limited("private_value_run", runBase),
      paste: pasteBlocked(policy) ? "blocked" : null,
    };
  }

  /** Whether the organization's rules refuse what a kept "Always" was given for, so Settings can say it is not in force. */
  function standingBlocked(policy, grant) {
    if (command(policy, grant.command).effect === "deny") return true;
    let target;
    try { target = JSON.parse(grant.key)[0]; } catch { return true; }
    if (!Array.isArray(target)) return true;
    const place = target[0] === "run" && Array.isArray(target[1]) && target[1].every((part) => typeof part === "string") ? { kind: "program", command: target[1] }
      : target[0] === "request" && typeof target[2] === "string" ? { kind: "request", url: target[2], method: target[1] }
      : target[0] === "site" && typeof target[1] === "string" ? { kind: "page", url: target[1], field: grant.field } : null;
    if (!place) return true;
    const secret = { key: `command:${JSON.stringify(grant.command)}`, name: `the value from ${privateValueProgramName(grant.command[0])}`, source: { kind: "command", command: grant.command } };
    return accountBound(policy, { secrets: [secret], place }).dial === "blocked";
  }
  const terminalRule = (policy) => policy.enabled ? matchingAgentPermissionRule(policy.rules, "private_value_terminal", "*") : null;
  const accountBound = (policy, use) => privateValueOrgBound({ layers: policy.layers, use, legacy: legacyOf(use.place.kind === "program" ? runs(policy, use.place.command) : site(policy, privateValueReportedTarget(use.place.url))) });
  function outOfForce(policy, use, scope, settings) {
    if (use.secrets.some((s) => s.source.kind === "command" ? !settings.commands || command(policy, s.source.command).effect === "deny" : !settings.paste || pasteBlocked(policy))) return true;
    const bound = accountBound(policy, use);
    return bound.dial === "blocked" || bound.dial === "ask_every_time" || (scope === "always" && bound.dial === "member_chat");
  }
  function placeUse(row) {
    return { secrets: [{ key: row.secret, name: row.name, source: { kind: "command", command: row.command } }], place: row.place === "programs" ? { kind: "program", command: ["*"], workspace: row.workspace } : { kind: "request", method: "GET", url: `https://${row.place.slice(5)}` } };
  }
  function visibleKeys(policy, stored, chat, settings) {
    return [...chat?.keys.values() ?? []].filter((k) => {
      if (outOfForce(policy, k.use, k.scope, settings)) return false;
      if (k.scope === "organization") {
        const bound = accountBound(policy, k.use);
        return bound.dial === "pre_approved" && bound.by.name === k.by && (bound.locked || !stored?.askAnyway.includes(k.secretKey));
      }
      if (stored?.askAnyway.includes(k.secretKey)) return false;
      if (k.scope === "always") return stored?.places.some((p) => `place:${p.id}` === k.id) || stored?.grants.some((p) => `standing:${p.id}` === k.id);
      return true;
    });
  }
  async function removeGrant(policy, id, sessionId) {
    if (id.startsWith("chat:")) {
      for (const [sid, chat] of chats) {
        if (sessionId !== undefined && sessionId !== sid) continue;
        for (const [key, grant] of chat.grants) if (grant.id === id) {
          chat.grants.delete(key); chat.keys.delete(id); changed(sid); return true;
        }
      }
      return false;
    }
    const account = accountOf(policy);
    if (!account || !standing) return false;
    if (id.startsWith("standing:")) {
      const rows = await standing.revoke(account, id.slice(9));
      for (const g of rows) event({ kind: "always_revoked", target: g.site, field: g.field, program: g.command[0] });
      if (!rows.length) return false;
    } else if (id.startsWith("place:")) {
      const rows = await standing.revokePlace(account, id.slice(6));
      for (const g of rows) event({ kind: "always_revoked", ...(g.place === "programs" ? {} : { target: `https://${g.place.slice(5)}` }), program: g.command[0], secret: g.name });
      if (!rows.length) return false;
    } else return false;
    for (const [sid, chat] of chats) if (chat.keys.delete(id)) changed(sid);
    changed(""); return true;
  }

  function settingsRows(policy, stored, own, kept) {
    const groups = new Map();
    function group(s) {
      const id = secretId(s.key);
      if (!groups.has(id)) groups.set(id, { id, name: s.name, source: sourceName(s), ...(stored?.askAnyway.includes(s.key) ? { askAnyway: true } : {}), uses: [] });
      return groups.get(id);
    }
    for (const p of stored?.places ?? []) {
      const use = placeUse(p);
      group(use.secrets[0]).uses.push({ id: `place:${p.id}`, kind: "always", place: placeLabel(p.place, "always"), by: "You", at: p.at, blocked: outOfForce(policy, use, "always", own), removable: true });
    }
    const commandRef = (g) => ({ key: `command:${JSON.stringify(g.command)}`, name: `the value from ${privateValueProgramName(g.command[0])}`, source: { kind: "command", command: g.command } });
    for (const g of stored?.grants ?? []) group(commandRef(g)).uses.push({ id: `standing:${g.id}`, kind: "exact", place: privateValueReportedTarget(g.site), by: "You", at: g.at, blocked: standingBlocked(policy, g), removable: true });
    for (const g of stored?.commands ?? []) group(commandRef(g)).uses.push({ id: g.id, kind: "remembered", place: g.label, by: "You", at: g.at, blocked: command(policy, g.command).effect === "deny", removable: true });
    for (const g of kept) group({ key: `pasted:${g.label}`, name: g.label, source: { kind: "kept" } }).uses.push({ id: g.id, kind: "kept", place: g.program ? privateValueProgramName(g.program) : g.site?.startsWith("run:") ? g.site.slice(4) : privateValueReportedTarget(g.site), by: "You", sessionId: g.sessionId, blocked: !own.paste || pasteBlocked(policy), removable: true });
    const activity = [];
    for (const [sid, chat] of chats) {
      for (const g of chat.grants.values()) group(g.ref).uses.push({ id: g.id, kind: "chat", place: placeLabel(g.place, "chat"), by: "You", at: g.at, sessionId: sid, blocked: outOfForce(policy, g.use, "chat", own), removable: true });
      for (const k of visibleKeys(policy, stored, chat, own)) if (k.scope === "organization") group(k.use.secrets[0]).uses.push({ id: k.id, kind: "organization", place: k.place, by: k.by, sessionId: sid, blocked: false, removable: false });
      for (const { row, use, off } of chat.history) {
        use.secrets.forEach(group);
        activity.unshift({ id: row.id, at: row.at, sessionId: sid, secret: row.secrets.join(", "), place: row.place, result: row.failed ? "failed" : off ? "off" : row.state === "approved" ? "used" : row.state, by: row.by.name, approval: row.approval, automatic: row.automatic });
      }
    }
    for (const key of stored?.askAnyway ?? []) {
      if (groups.has(secretId(key))) continue;
      if (key.startsWith("command:")) group(commandRef({ command: JSON.parse(key.slice(8)) }));
      else group({ key, name: key.slice(7), source: { kind: "pasted" } });
    }
    return { secrets: [...groups.values()], activity: activity.sort((a, b) => b.at - a.at).slice(0, RECENT_MAX) };
  }

  return {
    /** The grants used here and the last fifty decisions. @param {string} sessionId @returns {Promise<import("@openwork/types/desktop-ipc").PrivateValueChatState>} */
    async chat(sessionId) {
      const policy = await current(true);
      const chat = policy.enabled && chats.get(sessionId);
      const stored = policy.enabled && await storedFor(policy);
      return { enabled: policy.enabled, keys: visibleKeys(policy, stored, chat || null, await switches.read()).map(({ id, secret, place, by, scope, uses, stoppable }) => ({ id, secret, place, by, scope, uses, stoppable })),
        handsOff: effectiveHandsOff(policy, chat), receipts: chat ? chat.history.map(({ row }) => structuredClone(row)) : [] };
    },
    /** @param {string} sessionId @param {boolean} on */
    async setHandsOff(sessionId, on) {
      const policy = await current(true);
      if (!policy.enabled || typeof on !== "boolean" || !sessionId || (on && !privateValueHandsOffBound(genericBound(policy)).available)) return { ok: false };
      const chat = chatFor(sessionId);
      if (chat.handsOff !== on) {
        chat.handsOff = on; event({ kind: on ? "hands_off_enabled" : "hands_off_disabled" }); changed(sessionId);
      }
      return { ok: true };
    },
    /** @param {string} dial */
    setAsk(dial) {
      return editSettings(async () => {
        const policy = await current(true);
        const bound = privateValueMemberDialBound(genericBound(policy));
        const selected = memberDial(dial);
        if (!policy.enabled || selected !== dial || PRIVATE_VALUE_MEMBER_DIALS.indexOf(selected) > PRIVATE_VALUE_MEMBER_DIALS.indexOf(bound.max)) return { ok: false };
        await switches.write({ ...await switches.read(), ask: selected });
        event({ kind: "ask_setting_changed", setting: dial }); changed(""); return { ok: true };
      });
    },
    /** @param {string} sessionId @param {string} id */
    async stopKey(sessionId, id) {
      const policy = await current(true);
      const key = chats.get(sessionId)?.keys.get(id);
      return { ok: !!(policy.enabled && key?.stoppable && await removeGrant(policy, id, sessionId)) };
    },
    /** @param {string} sessionId @param {string} receiptId @param {string} action */
    async receiptAction(sessionId, receiptId, action) {
      const policy = await current(true);
      const chat = chats.get(sessionId);
      const item = chat?.history.find(({ row }) => row.id === receiptId);
      if (!policy.enabled || !item || item.busy) return { ok: false };
      const { row, use, target } = item;
      if (action === "undo" ? row.done !== "requested" : row.offer !== action || row.done !== null) return { ok: false };
      item.busy = true;
      try {
        if (action === "stop") {
          if (item.handsOff) {
            if (!chat.handsOff) return { ok: false };
            chat.handsOff = false; event({ kind: "hands_off_disabled" });
          } else {
            let stopped = false;
            for (const id of item.keys) if (await removeGrant(policy, id, sessionId)) stopped = true;
            if (!stopped) return { ok: false };
          }
          row.done = "stopped";
        } else if (action === "ask_next_time") {
          const account = accountOf(policy);
          if (!account || use.secrets.some((s) => { const b = accountBound(policy, { place: use.place, secrets: [s] }); return b.locked && b.dial === "pre_approved"; })) return { ok: false };
          const keys = await standing.setAskAnyway(account, use.secrets.map((s) => s.key), true);
          for (const key of keys) event({ kind: "ask_anyway_set", secret: use.secrets.find((s) => s.key === key).name, target });
          row.done = "asking"; changed("");
        } else if (action === "request_access" || action === "undo") {
          for (const secret of row.secrets) event({ kind: action === "undo" ? "access_request_withdrawn" : "access_requested", secret, target });
          row.done = action === "undo" ? null : "requested";
        } else return { ok: false };
        changed(sessionId); return { ok: true };
      } catch { return { ok: false }; } finally { item.busy = false; }
    },
    /** Whether fields can be filled with private values at all: the organization's rollout, confirmed. */
    enabled: async () => (await current()).enabled,
    /**
     * Resolves the current policy before using a grant, then checks it again after any card. A refusal
     * names the deciding layer without exposing a value, command line or request path.
     * @param {string} sessionId
     * @param {{ site?: string, use?: PrivateValueUse, fills: PrivateValueFill[], workspace?: string, checkExistingAuth?: boolean, names?: Array<string | null> }} request
     * @param {AbortSignal} signal
     * @returns {Promise<{ approved: boolean, values: Array<string | null>, keep: boolean[], scope?: PrivateValueApproval, refused?: { code: string, error: string } }>}
     */
    async approve(sessionId, request, signal) {
      const no = { approved: false, values: [], keep: [] };
      const policy = await current(true);
      if (!policy.enabled || signal.aborted) return no;
      // Named as a source is enough, approved or not: the agent said this command prints private values.
      const named = request.fills.flatMap((fill) => Array.isArray(fill.command) ? [fill.command] : "program" in fill ? [[fill.program]] : [])
        .filter((argv) => argv.every((part) => typeof part === "string"));
      await sources.add(privateValueSourcesNamed(named)).catch(() => undefined);
      const own = await switches.read();
      const use = valueUse(request);
      const denied = (rule) => noUse(sessionId, request, use, rule, rule.result === "off" ? YOU : rule.source && rule.source !== "Everyone" ? { layer: "team", name: rule.source } : { layer: "organization", name: "Everyone" });
      const blocked = (outcome) => noUse(sessionId, request, use, { result: "blocked", code: use.place.kind === "program" ? "value_run_blocked" : "values_blocked", error: `${outcome.summary} Nothing was used. ${TELL}` }, outcome.by);
      const refused = refusal(policy, own, request);
      if (refused) return denied(refused);
      const first = await resolve(sessionId, policy, own, request, use);
      if (first.outcome.result === "blocked") return blocked(first.outcome);
      if (signal.aborted || owner !== privateValueAccountKey(policy.scope)) return no;
      const { outcome, stored, bound, covering, exact } = first;
      if (outcome.result === "auto" && request.fills.every((f) => f.ask === undefined || f.kept === true)) {
        const org = outcome.by.layer === "organization" || outcome.by.layer === "team";
        const handsOff = outcome.by.layer === "chat" && !outcome.grant;
        const scope = exact || org || outcome.grant?.scope === "always" ? "always" : "chat";
        const keys = org ? use.secrets.map((s) => ({ id: `org:${secretId(JSON.stringify([s.key, privateValuePlaceName(use.place), bound.by, bound.rule?.id]))}`, secret: s.key, scope: "organization" })) : covering;
        const decided = org ? `Allowed by ${outcome.by.name}` : handsOff ? "Allowed by hands-off mode in this chat" : scope === "always" ? "Always allowed by you" : "Allowed by you for this chat";
        receipt(sessionId, request, use, "used", outcome.by, decided, scope, org ? (bound.locked || !stored ? null : "ask_next_time") : "stop", { keys, handsOff });
        return { approved: true, values: request.fills.map(() => null), keep: request.fills.map(() => false), scope };
      }
      if (await needsInfisicalProject(request.fills, request.workspace)) {
        return { ...no, refused: {
          code: "source_needs_project",
          error: "No approval was requested and nothing ran. Infisical is configured in the workspace, but source commands start in the home folder. Use the configured project command if permitted. If OpenWork must supply the value, reuse the exact working source for this project or specify the known project explicitly. Do not guess or print the value.",
        } };
      }
      if (signal.aborted || owner !== privateValueAccountKey(policy.scope)) return no;
      if (request.checkExistingAuth && (request.use?.kind === "run" || request.use?.kind === "request") && request.fills.some(fill => fill.command)) {
        const project = request.workspace && path.isAbsolute(request.workspace) && await hasInfisicalProject(request.workspace);
        return { ...no, refused: {
          code: "check_existing_auth",
          error: [
            "Nothing ran and no card was shown. Check for an existing signed-in CLI, connected tool, inherited environment or configured project runner first.",
            request.fills.some(fill => fill.command && privateValueProgramName(fill.command[0]) === "gh") ? "For GitHub pull requests, prefer the matching permitted gh pr command without fetching a token." : "",
            project ? "This workspace has an Infisical project. Look for an existing project script using infisical run, not a command that prints a key." : "",
            "Use a permitted route that keeps values private. Do not print credentials, broaden access, bypass a block or repeat a side effect to test authentication.",
            "Only if injection is necessary, set programFallback to the reason you verified. Normal permission checks still apply.",
          ].filter(Boolean).join(" "),
        } };
      }
      const fills = request.fills.map((fill) => fill.command && stored?.commands.some((e) => sameCommand(e.command, fill.command)) ? { ...fill, remembered: true } : fill);
      // The rules were just read again: what the chat shows about its keys and hands-off follows them before the card does.
      changed(sessionId);
      const answer = await approveValues(sessionId, { ...(request.use ? { use: request.use } : { site: request.site }), fills, limits: {
        everyTime: false, paste: own.paste && !pasteBlocked(policy), keep: own.keep, decision: cardOf(use, outcome),
      } }, signal);
      if (answer?.approved !== true || signal.aborted) {
        receipt(sessionId, request, use, "declined", YOU, "You said no", "once", null);
        return no;
      }
      const fresh = await current(true);
      if (!fresh.enabled) return no;
      const settings = await switches.read();
      const later = refusal(fresh, settings, request);
      if (later) return denied(later);
      const next = await resolve(sessionId, fresh, settings, request, use);
      if (next.outcome.result === "blocked") return blocked(next.outcome);
      // Pasting instead approves a different source. It never approves running the command later.
      const substituted = request.fills.some((f, i) => f.command && typeof answer.values[i] === "string");
      if (substituted) {
        const pasted = { ...request, fills: request.fills.map((f, i) => f.command && typeof answer.values[i] === "string" ? { field: f.field, ask: request.names?.[i] ?? `the value from ${privateValueProgramName(f.command[0])}` } : f) };
        const refusedPaste = refusal(fresh, settings, pasted);
        if (refusedPaste) return denied(refusedPaste);
        const actual = await resolve(sessionId, fresh, settings, pasted, valueUse(pasted));
        if (actual.outcome.result === "blocked") return blocked(actual.outcome);
      }
      const available = (o) => o.offers.some((offer) => offer.scope === answer.scope && offer.available);
      const account = accountOf(fresh);
      let scope = !substituted && privateValueAccountKey(fresh.scope) === privateValueAccountKey(policy.scope) && available(outcome) && available(next.outcome) ? answer.scope : "once";
      if (scope !== "always" && scope !== "chat") scope = "once";
      const grantsFor = privateValueGrantsFor(use, scope, sessionId);
      const keys = [];
      if (scope === "always") {
        try {
          const rows = grantsFor.map((g) => {
            const s = use.secrets.find((s) => s.key === g.secret);
            if (s?.source.kind !== "command") throw new Error("Only a command source can be kept across chats.");
            return { secret: g.secret, command: s.source.command, name: s.name, place: g.place, workspace: g.workspace };
          });
          const { added, grants: saved } = await standing.grantPlaces(account, rows);
          for (const row of added) event({ kind: "always_granted", target: reportTargetOf(request), field: request.fills[use.secrets.findIndex((s) => s.key === row.secret)]?.field, program: row.command[0], secret: row.name });
          keys.push(...saved.map(memberGrant));
        } catch { scope = "once"; }
      }
      if (scope === "chat") for (const g of grantsFor) {
        const chat = chatFor(sessionId);
        const s = use.secrets.find((s) => s.key === g.secret);
        const grant = chat.grants.get(g.id) ?? { ...g, id: `chat:${randomUUID()}`, ref: s, use: { place: use.place, secrets: [s] }, at: now() };
        chat.grants.set(g.id, grant); keys.push(grant);
      }
      const decided = scope === "always" ? "You always allow this" : scope === "chat" ? "You allowed for this chat" : "You allowed once";
      receipt(sessionId, request, use, "approved", YOU, decided, scope, scope === "once" ? null : "stop", { keys });
      return { approved: true, values: answer.values, keep: request.fills.map((f, i) => scope !== "once" && settings.keep && f.ask !== undefined && typeof answer.values[i] === "string"), ...(scope !== "once" ? { scope } : {}) };
    },
    /**
     * What the agent's own terminal may not run, and who set that, while the organization keeps private values out
     * of it: every program named as a source, and for a general-purpose program the command with the arguments it
     * was named with. Off with the rollout, or when the rules could not be confirmed: the block is part of this
     * feature and no more.
     * @returns {Promise<{ blocked: boolean, source?: string, programs?: string[], commands?: string[][] }>}
     */
    async terminal() {
      const rule = terminalRule(await current());
      if (rule?.effect !== "deny") return { blocked: false };
      const named = await sources.list().catch(() => ({ programs: [], commands: [] }));
      // A general-purpose program an earlier version recorded whole is not refused whole: it is kept and listed,
      // and only a command it is named with from now on is refused.
      const programs = named.programs.filter((name) => !privateValueGeneralPurpose(name));
      return { blocked: true, source: rule.source, programs, ...(named.commands.length ? { commands: named.commands } : {}) };
    },
    /** What became of one approved fill, as the browser reports it. @param {string} sessionId @param {Omit<PrivateValueRecord, "at" | "sessionId">} fill */
    note(sessionId, fill) {
      if (typeof sessionId !== "string" || typeof fill?.site !== "string" || typeof fill.field !== "string" || typeof fill.result !== "string") return;
      const match = secretId(fill.site);
      const item = chats.get(sessionId)?.history.findLast((e) => (e.row.state === "used" || e.row.state === "approved") && e.match === match && e.fields.includes(fill.field));
      const index = item?.fields.findIndex((f, i) => f === fill.field && !item.noted.has(i));
      const name = item?.row.secrets[index >= 0 ? index : item.fields.indexOf(fill.field)];
      if (item) {
        item.noted.add(index);
        if (fill.result !== "filled") item.row.failed = true;
        changed(sessionId);
      }
      record({ sessionId, site: fill.site, field: fill.field, source: fill.source === "paste" || fill.source === "kept" ? fill.source : "command",
        ...(typeof fill.program === "string" ? { program: fill.program } : {}), result: fill.result, secret: name ?? (fill.program ? `the value from ${privateValueProgramName(fill.program)}` : "Private value"),
        decidedBy: item?.row.by ?? YOU, automatic: item?.row.automatic ?? false, approval: item?.row.approval ?? "once" }, item?.target);
    },
    /**
     * Named command sources the agent may ask for in a later chat. Naming a source never decides its use.
     * @returns {Promise<Array<{ label: string, command: string[] }>>}
     */
    async remembered() {
      const policy = await current(true);
      const account = policy.enabled ? accountOf(policy) : null;
      if (!account || !standing) return [];
      const kept = await standing.read(account).catch(() => null);
      const commands = new Map();
      const own = await switches.read();
      if (!own.commands) return [];
      for (const g of kept?.places ?? []) if (command(policy, g.command).effect !== "deny" && accountBound(policy, placeUse(g)).dial !== "blocked") commands.set(g.secret, { label: g.name, command: [...g.command] });
      for (const g of kept?.grants ?? []) if (!standingBlocked(policy, g)) commands.set(`command:${JSON.stringify(g.command)}`, { label: `the value from ${privateValueProgramName(g.command[0])}`, command: [...g.command] });
      for (const e of kept?.commands ?? []) if (command(policy, e.command).effect !== "deny" && accountBound(policy, placeUse({ name: e.label, secret: `command:${JSON.stringify(e.command)}`, command: e.command, place: "programs" })).dial !== "blocked") commands.set(`command:${JSON.stringify(e.command)}`, { label: e.label, command: [...e.command] });
      return [...commands.values()];
    },
    /** Everything Settings shows, read fresh. No value is in it. @returns {Promise<import("@openwork/types/desktop-ipc").PrivateValueSettings>} */
    async list() {
      const policy = await current(true);
      if (!policy.enabled) {
        return { enabled: false, switches: { ...SWITCHES_ON }, organization: { fills: null, commands: null, runs: null, paste: null }, always: [], kept: [], remembered: [],
          terminal: { kept: false, programs: [], commands: [] }, recent: [], ask: { dial: "per_chat", max: "every_time" }, secrets: [], activity: [] };
      }
      const account = accountOf(policy);
      const kept = account && standing ? await standing.read(account).catch(() => null) : null;
      const rule = terminalRule(policy);
      const named = await sources.list().catch(() => ({ programs: [], commands: [] }));
      const enforced = rule?.effect === "deny";
      const own = await switches.read();
      const { ask: dial, ...ownSwitches } = own;
      const { max, reason } = privateValueMemberDialBound(genericBound(policy));
      const pasted = secrets.listAllKept().map((entry) => ({ id: JSON.stringify([entry.sessionId, entry.site, entry.label]), sessionId: entry.sessionId,
        ...(entry.site.startsWith("command:") ? { program: entry.site.slice(8) } : { site: entry.site }), label: entry.label }));
      return {
        enabled: true,
        switches: ownSwitches, ask: { dial: memberDial(dial), max, ...(reason ? { lockedReason: reason } : {}) },
        ...settingsRows(policy, kept, own, pasted),
        organization: organization(policy),
        always: [
          ...grants.list().map((grant) => ({
            id: grant.id, scope: /** @type {const} */ ("chat"), sessionId: grant.sessionId, site: grant.site, field: grant.field,
            ...(grant.command ? { command: grant.command.join(" ") } : { kept: /** @type {const} */ (true) }),
            blocked: grant.command ? site(policy, grant.site).effect === "deny" || command(policy, grant.command).effect === "deny"
              : !grant.site.startsWith("run ") && site(policy, grant.site).effect === "deny",
          })),
          ...(kept?.grants ?? []).map((grant) => ({
            id: `standing:${grant.id}`, scope: /** @type {const} */ ("always"), sessionId: "", site: grant.site, field: grant.field, command: grant.command.join(" "), at: grant.at,
            blocked: standingBlocked(policy, grant),
          })),
        ],
        kept: pasted,
        remembered: (kept?.commands ?? []).map((entry) => ({ id: entry.id, label: entry.label, command: entry.command.join(" "), at: entry.at, blocked: command(policy, entry.command).effect === "deny" })),
        terminal: {
          kept: enforced,
          ...(enforced ? { setBy: rule.source } : {}),
          programs: named.programs.map((program) => {
            const general = privateValueGeneralPurpose(program);
            // What the organization keeps out stays out; a general-purpose program recorded whole is never refused whole.
            return { id: JSON.stringify(["program", program]), program, ...(general ? { general: /** @type {const} */ (true) } : {}), removable: general || !enforced };
          }),
          commands: named.commands.map((argv) => ({ id: JSON.stringify(["command", argv]), command: argv.join(" "), removable: !enforced })),
        },
        recent: recent.map((entry) => ({ ...entry })),
      };
    },
    /**
     * One of the person's switches. Turning off pasting or keeping lets go of every value kept for a chat, and
     * turning off commands ends every "Always", in this chat or kept, so nothing approved before outlives the switch.
     * @param {string} name @param {boolean} enabled
     */
    setSwitch(name, enabled) {
      return editSettings(async () => {
        if (!PRIVATE_VALUE_SWITCHES.some((entry) => entry === name) || typeof enabled !== "boolean") return { ok: false };
        const next = { ...await switches.read(), [name]: enabled };
        await switches.write(next);
        if (!enabled && name !== "commands") secrets.forgetAllKept();
        if (!enabled && name === "commands") {
          grants.remove();
          for (const [id, chat] of chats) { chat.grants.clear(); chat.keys.clear(); changed(id); }
          const account = accountOf(await current(true));
          if (account && standing) {
            const places = await standing.revokePlace(account);
            for (const g of places) event({ kind: "always_revoked", ...(g.place !== "programs" ? { target: `https://${g.place.slice(5)}` } : {}), secret: g.name, program: g.command[0] });
            const ended = await standing.revoke(account);
            for (const grant of ended) event({ kind: "always_revoked", target: grant.site, field: grant.field, program: grant.command[0] });
          }
        }
        changed(""); return { ok: true };
      });
    },
    /**
     * Ends one "Always", stops keeping one value, forgets one remembered command, or lets one source back into the
     * agent's terminal. A source the organization keeps out stays out: only a general-purpose program recorded
     * whole, which is not refused, or any entry while the organization allows these programs in the terminal, can
     * be removed here.
     * @param {"always" | "kept" | "remembered" | "source" | "grant" | "ask_anyway"} kind @param {string} id
     */
    async remove(kind, id) {
      if (typeof id !== "string" || !id) return { ok: false };
      if (kind === "grant" || (kind === "always" && id.startsWith("standing:"))) {
        const policy = await current(true);
        return { ok: policy.enabled && await removeGrant(policy, id, undefined) };
      }
      if (kind === "ask_anyway") {
        const policy = await current(true);
        const stored = await storedFor(policy);
        const key = stored?.askAnyway.find((key) => secretId(key) === id);
        if (!key) return { ok: false };
        const ended = await standing.setAskAnyway(policy.scope, [key], false);
        if (ended.length) {
          const name = [...chats.values()].flatMap((chat) => chat.history).flatMap((item) => item.use.secrets).find((s) => s.key === key)?.name
            ?? stored.places.find((p) => p.secret === key)?.name ?? (key.startsWith("pasted:") ? key.slice(7) : `the value from ${privateValueProgramName(JSON.parse(key.slice(8))[0])}`);
          event({ kind: "ask_anyway_cleared", secret: name }); changed("");
        }
        return { ok: ended.length > 0 };
      }
      if (kind === "always") return { ok: grants.remove(id) };
      if (kind === "remembered") {
        const account = accountOf(await current());
        if (!account || !standing) return { ok: false };
        const forgotten = await standing.forget(account, id);
        if (forgotten) event({ kind: "command_forgotten", program: forgotten.command[0] });
        return { ok: forgotten !== null };
      }
      if (kind === "source") {
        let entry;
        try { entry = JSON.parse(id); } catch { return { ok: false }; }
        if (!Array.isArray(entry) || entry.length !== 2) return { ok: false };
        const enforced = terminalRule(await current())?.effect === "deny";
        if (entry[0] === "program" && typeof entry[1] === "string") {
          if (enforced && !privateValueGeneralPurpose(entry[1])) return { ok: false };
          const removed = await sources.remove({ program: entry[1] });
          if (removed) event({ kind: "terminal_source_removed", program: entry[1] });
          return { ok: removed };
        }
        if (entry[0] === "command" && isSourceCommand(entry[1])) {
          if (enforced) return { ok: false };
          const removed = await sources.remove({ command: entry[1] });
          if (removed) event({ kind: "terminal_source_removed", program: entry[1][0] });
          return { ok: removed };
        }
        return { ok: false };
      }
      if (kind !== "kept") return { ok: false };
      let sessionId, where, label;
      try { [sessionId, where, label] = JSON.parse(id); } catch { return { ok: false }; }
      if (![sessionId, where, label].every((value) => typeof value === "string")) return { ok: false };
      return { ok: secrets.forget({ sessionId, site: where, label }) };
    },
  };
}

function memorySources() {
  /** @type {Set<string>} */
  const programs = new Set();
  /** @type {string[][]} */
  let commands = [];
  return {
    /** @returns {Promise<{ programs: string[], commands: string[][] }>} */
    list: async () => ({ programs: [...programs].sort(), commands: commands.map((command) => [...command]) }),
    /** @param {{ programs?: string[], commands?: string[][] }} named */
    add: async (named) => {
      for (const name of named.programs ?? []) if (name) programs.add(name);
      for (const command of named.commands ?? []) if (isSourceCommand(command) && !commands.some((entry) => sameCommand(entry, command))) commands.push([...command]);
    },
    /** @param {{ program: string } | { command: string[] }} entry */
    remove: async (entry) => {
      if ("program" in entry) return programs.delete(entry.program);
      const before = commands.length;
      commands = commands.filter((command) => !sameCommand(command, entry.command));
      return commands.length < before;
    },
  };
}
