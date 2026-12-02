import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { agentPermissionDenialMessage, decideAgentPermission, matchingAgentPermissionRule, wildcardMatch } from "@openwork/types/den/agent-permissions-runtime";
import { privateValueAccountKey } from "./private-value-standing.mjs";

/**
 * Who decides whether a field of a website is filled with a value the agent never sees (`fill_from`), before the
 * person is shown the approval card: their organization's agent permissions, then their own three switches in
 * Settings. Nothing here loosens the card. The organization can block a site, a command or pasting, or make every
 * fill ask; the person can turn off commands, pasting, or keeping a pasted value for the chat. The card itself is
 * always shown: no setting fills a field without the person's yes.
 *
 * It also holds what Settings lists: the commands the person chose "Always" for, the values kept for a chat, and
 * the most recent fills. None of the three holds a value, and all of it is in memory only.
 *
 * Every program the agent names as the source of a private value becomes fill-only: while the organization keeps
 * private values out of the agent's own terminal, the engine refuses any terminal command that runs it. Which
 * programs those are is decided by use, never by a list of known names, and is kept on disk so a restart does not
 * let one back in. A general-purpose program, such as a shell or a language runtime, is fill-only with the
 * arguments it was named with and no others.
 *
 * Three answers to a card: once, for this chat (in memory), or always (kept for the signed-in member on this
 * computer, for exactly the source and use the card showed). A command the person asked to remember is a named
 * source and no more: its card is still shown.
 */

/** @typedef {{ commands: boolean, paste: boolean, keep: boolean }} PrivateValueSwitches */
/** @typedef {{ enabled: boolean, rules: import("@openwork/types/den/agent-permissions-runtime").AgentPermissionRule[], scope?: import("./private-value-standing.mjs").PrivateValueAccount | null }} PrivateValuePolicy */
/** @typedef {{ field: string, command: string[], needs?: string, ask?: undefined, kept?: undefined, unlock?: undefined } | { field: string, ask: string, kept?: true, command?: undefined, needs?: undefined, unlock?: undefined } | { unlock: string, program: string, ask: string, kept?: true, field?: undefined, command?: undefined, needs?: undefined }} PrivateValueFill */
/** @typedef {{ kind: "run", command: string[] } | { kind: "request", method: string, url: string, origin: string, digest?: string, seal?: Array<{ name: string, from: string, for: string }> }} PrivateValueUse */
/** @typedef {"once" | "chat" | "always"} PrivateValueApproval */
/** @typedef {{ at: number, sessionId: string, site: string, field: string, source: "command" | "paste" | "kept", program?: string, result: string, approval?: PrivateValueApproval }} PrivateValueRecord */
/**
 * A change to what is kept, as the organization's audit log receives it: never a value, an argument, a path or a body.
 * @typedef {{ at: number, kind: "always_granted" | "always_revoked" | "command_remembered" | "command_forgotten" | "terminal_source_removed", target?: string, field?: string, program?: string }} PrivateValueEvent
 */

export const PRIVATE_VALUE_SWITCHES = /** @type {const} */ (["commands", "paste", "keep"]);
/** @type {PrivateValueSwitches} */
const SWITCHES_ON = { commands: true, paste: true, keep: true };
/** @type {PrivateValuePolicy} */
const OFF = { enabled: false, rules: [] };
const RECENT_MAX = 50;
const TELL = "Tell the person what was refused. Never ask them to type the value in the chat; if they want to enter it themselves, call browser_handoff.";

/** The person's three switches, kept in one small file of this computer's private app data. */
export function createPrivateValueSwitchStore({ file }) {
  /** @type {PrivateValueSwitches | null} */
  let known = null;
  return {
    /** @returns {Promise<PrivateValueSwitches>} */
    async read() {
      if (known) return { ...known };
      /** @type {PrivateValueSwitches} */
      const switches = { ...SWITCHES_ON };
      try {
        const saved = JSON.parse(await readFile(file, "utf8"));
        // Only an explicit off turns a switch off: a file that cannot be read leaves the card as the one gate.
        for (const name of PRIVATE_VALUE_SWITCHES) if (saved?.[name] === false) switches[name] = false;
      } catch { /* Never written, or unreadable: every switch is on. */ }
      known = switches;
      return { ...switches };
    },
    /** @param {PrivateValueSwitches} switches */
    async write(switches) {
      const next = { commands: switches.commands !== false, paste: switches.paste !== false, keep: switches.keep !== false };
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
  };
}

/**
 * Where values went, as the organization's audit log is told: a website's origin, a program by its file name
 * without its arguments, or a request by its method and the site it went to without its path. The member's own
 * list keeps the whole command or address.
 * @param {string} site
 */
export function privateValueReportedTarget(site) {
  if (site.startsWith("run ")) return `run ${path.win32.basename(site.slice(4).trim().split(/\s+/)[0] ?? "")}`;
  const request = /^(GET|POST|PUT|PATCH|DELETE) (\S+)$/.exec(site);
  if (!request) return site;
  try { return `${request[1]} ${new URL(request[2]).origin}`; } catch { return request[1]; }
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

/**
 * @param {{
 *   readPolicy: () => Promise<unknown>,
 *   switches: { read: () => Promise<PrivateValueSwitches>, write: (switches: PrivateValueSwitches) => Promise<void> },
 *   approveValues: (sessionId: string, request: { site?: string, use?: PrivateValueUse, fills: PrivateValueFill[], limits: { everyTime: boolean, paste: boolean, keep: boolean, everywhere?: true, remember?: true } }, signal: AbortSignal) => Promise<{ approved: boolean, values: Array<string | null>, keep: boolean[], scope?: PrivateValueApproval, remember?: boolean[] }>,
 *   grants: { list: () => Array<{ id: string, sessionId: string, site: string, field: string, command?: string[], kept?: true }>, remove: (id?: string) => boolean },
 *   sources?: { list: () => Promise<{ programs: string[], commands: string[][] }>, add: (named: { programs?: string[], commands?: string[][] }) => Promise<void>, remove: (entry: { program: string } | { command: string[] }) => Promise<boolean> },
 *   standing?: ReturnType<typeof import("./private-value-standing.mjs").createPrivateValueStandingStore>,
 *   onEvent?: (event: PrivateValueEvent) => void,
 *   secrets: { listAllKept: () => Array<{ sessionId: string, site: string, label: string }>, forget: (input: { sessionId: string, site: string, label: string }) => boolean, forgetAllKept: () => void },
 *   onRecord?: (record: PrivateValueRecord) => void,
 *   now?: () => number,
 *   policyMs?: number,
 * }} input
 */
export function createPrivateValues({ readPolicy, switches, approveValues, grants, sources = memorySources(), standing, secrets, onRecord, onEvent, now = Date.now, policyMs = 30_000 }) {
  let cached = { at: Number.NEGATIVE_INFINITY, policy: OFF };
  /** How the latest use of each place in each chat was approved, for the record of what became of it. @type {Map<string, PrivateValueApproval>} */
  const approvals = new Map();
  const APPROVALS_MAX = 500;
  /** @type {Promise<PrivateValuePolicy> | null} */
  let reading = null;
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
    : request.use.kind === "run" ? `run ${privateValueCommandLines(request.use.command)[0]}`.slice(0, 400) : `${request.use.method} ${request.use.url}`.slice(0, 400);
  const pasteBlocked = (policy) => decideAgentPermission(policy.rules, "private_value_paste", ["*"]).effect !== "allow";
  const has = (policy, action, effect) => policy.rules.some((rule) => rule.action === action && rule.effect === effect);

  /**
   * The organization's answer, read again after `policyMs`. Anything but a confirmed yes with its rules is off:
   * a fill is refused while the rules that might block it cannot be read.
   * @returns {Promise<PrivateValuePolicy>}
   */
  async function current(fresh = false) {
    if (!fresh && now() - cached.at < policyMs) return cached.policy;
    reading ??= (async () => {
      /** @type {PrivateValuePolicy} */
      let policy = OFF;
      try {
        const read = /** @type {{ enabled?: unknown, rules?: unknown, scope?: unknown } | null} */ (await readPolicy());
        if (read?.enabled === true && Array.isArray(read.rules)) {
          const scope = /** @type {import("./private-value-standing.mjs").PrivateValueAccount | null} */ (privateValueAccountKey(read.scope) ? read.scope : null);
          policy = { enabled: true, rules: read.rules, scope };
        }
      } catch { /* Not confirmed: off until the next read. */ }
      cached = { at: now(), policy };
      // A value pasted before the organization turned pasting off is not typed afterwards.
      if (policy.enabled && pasteBlocked(policy)) secrets.forgetAllKept();
      return policy;
    })().finally(() => { reading = null; });
    return reading;
  }

  /** @param {Omit<PrivateValueRecord, "at">} entry */
  function record(entry) {
    const approval = approvals.get(approvalKey(entry.sessionId, entry.site));
    const kept = { at: now(), ...entry, ...(approval && entry.result === "filled" ? { approval } : {}) };
    recent.unshift(kept);
    recent.length = Math.min(recent.length, RECENT_MAX);
    try { onRecord?.(kept); } catch { /* Reporting a fill never decides it. */ }
  }
  /** @param {Omit<PrivateValueEvent, "at">} entry */
  function event(entry) {
    try { onEvent?.({ at: now(), ...entry }); } catch { /* Reporting a change never decides it. */ }
  }
  // A use is noted with its command quoted for reading and approved with it as written: both name the same place.
  const approvalKey = (sessionId, shown) => `${sessionId}\n${privateValueReportedTarget(shown)}`;
  /** @param {string} sessionId @param {string} shown @param {PrivateValueApproval} approval */
  function approvedAs(sessionId, shown, approval) {
    const key = approvalKey(sessionId, shown);
    approvals.delete(key);
    approvals.set(key, approval);
    if (approvals.size > APPROVALS_MAX) approvals.delete(approvals.keys().next().value);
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
  const sameAccount = (left, right) => left !== null && right !== null && privateValueAccountKey(left) === privateValueAccountKey(right);
  const rowsOf = (fills) => fills.filter((fill) => typeof fill.field === "string");
  const sourceOf = (fill) => fill.command !== undefined ? "command" : fill.kept === true ? "kept" : "paste";
  function recordAll(sessionId, request, result) {
    for (const fill of rowsOf(request.fills)) {
      record({ sessionId, site: shownOf(request), field: String(fill.field), source: sourceOf(fill),
        ...(Array.isArray(fill.command) ? { program: String(fill.command[0]) } : {}), result });
    }
  }

  /**
   * Why this request is refused before the person is asked, or null. The organization's rules come first, so what
   * the agent is told names the rule that cannot be changed on this computer.
   * @returns {{ code: string, error: string, result: "blocked" | "off" } | null}
   */
  function refusal(policy, own, request) {
    const target = siteOf(request);
    const where = target === null ? { effect: "allow", rule: null } : site(policy, target);
    if (where.effect === "deny") {
      return { code: "values_blocked", result: "blocked",
        error: `${where.rule ? agentPermissionDenialMessage(where.rule, target) : "Your organization blocks filling private values on this website."} Nothing was run or typed. ${TELL}` };
    }
    if (request.use?.kind === "run") {
      const decision = runs(policy, request.use.command);
      if (decision.effect === "deny") {
        return { code: "value_run_blocked", result: "blocked",
          error: `${decision.rule ? agentPermissionDenialMessage(decision.rule, privateValueCommandLines(request.use.command)[0]) : "Your organization blocks giving private values to this program."} Nothing was run. ${TELL}` };
      }
    }
    const seal = request.use?.kind === "request" ? request.use.seal ?? [] : [];
    for (const entry of seal) {
      const later = site(policy, entry.for);
      if (later.effect === "deny") {
        return { code: "values_blocked", result: "blocked",
          error: `${later.rule ? agentPermissionDenialMessage(later.rule, entry.for) : "Your organization blocks private values for this website."} ${entry.name} cannot be kept for it. Nothing was sent. ${TELL}` };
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
      const lines = privateValueCommandLines(fill.command);
      const decision = command(policy, fill.command);
      if (decision.effect === "deny") {
        return { code: "value_command_blocked", result: "blocked",
          error: `${decision.rule ? agentPermissionDenialMessage(decision.rule, lines[0]) : "Your organization blocks getting a private value from this command."} Nothing was run or typed.${instead} ${TELL}` };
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
      return { code: "value_paste_blocked", result: "blocked",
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
    if (target[0] === "run") return runs(policy, target[1]).effect === "deny";
    let where = target[0] === "site" ? target[1] : null;
    if (target[0] === "request") { try { where = new URL(target[2]).origin; } catch { return true; } }
    if (typeof where !== "string") return true;
    return site(policy, where).effect === "deny";
  }
  const terminalRule = (policy) => policy.enabled ? matchingAgentPermissionRule(policy.rules, "private_value_terminal", "*") : null;

  return {
    /** Whether fields can be filled with private values at all: the organization's rollout, confirmed. */
    enabled: async () => (await current()).enabled,
    /**
     * Asks the person, unless their organization or their own settings already said no, or they chose "Always"
     * for exactly this source and use before. `refused` says which and why, in words for the agent; nothing ran
     * and nothing was typed.
     * @param {string} sessionId
     * @param {{ site: string, use?: undefined, fills: PrivateValueFill[] } | { site?: undefined, use: PrivateValueUse, fills: PrivateValueFill[] }} request
     * @param {AbortSignal} signal
     * @returns {Promise<{ approved: boolean, values: Array<string | null>, keep: boolean[], scope?: PrivateValueApproval, refused?: { code: string, error: string } }>}
     */
    async approve(sessionId, request, signal) {
      const no = { approved: false, values: [], keep: [] };
      const policy = await current();
      if (!policy.enabled) return no;
      // Named as a source is enough, approved or not: the agent said this command prints private values.
      const named = request.fills.flatMap((fill) => Array.isArray(fill.command) ? [fill.command] : "program" in fill ? [[fill.program]] : [])
        .filter((argv) => argv.every((part) => typeof part === "string"));
      await sources.add(privateValueSourcesNamed(named)).catch(() => undefined);
      const own = await switches.read();
      const refused = refusal(policy, own, request);
      if (refused) {
        recordAll(sessionId, request, refused.result);
        return { ...no, refused: { code: refused.code, error: refused.error } };
      }
      const target = siteOf(request);
      const where = request.use?.kind === "run" ? runs(policy, request.use.command) : site(policy, target);
      // The organization's own Ask first asks whatever was approved before, as it does for uploads.
      const everyTime = where.effect === "ask" && where.rule !== null;
      const shown = shownOf(request);
      const account = accountOf(policy);
      // A store that cannot be read keeps nothing and offers nothing to keep: the card is the one gate.
      const kept = account && standing ? await standing.read(account).catch(() => null) : null;
      const rows = kept && !everyTime ? standingRows(request) : null;
      if (rows && kept && rows.every((row) => kept.grants.some((grant) => grant.key === row.key))) {
        approvedAs(sessionId, shown, "always");
        return { approved: true, values: request.fills.map(() => null), keep: request.fills.map(() => false), scope: "always" };
      }
      const fills = kept?.commands.length
        ? request.fills.map((fill) => Array.isArray(fill.command) && kept.commands.some((entry) => sameCommand(entry.command, fill.command)) ? { ...fill, remembered: /** @type {const} */ (true) } : fill)
        : request.fills;
      const canRemember = kept !== null && request.fills.some((fill) => Array.isArray(fill.command));
      const answer = await approveValues(sessionId, { ...(request.use ? { use: request.use } : { site: request.site }), fills, limits: {
        everyTime,
        paste: own.paste && !pasteBlocked(policy),
        keep: own.keep,
        ...(rows ? { everywhere: /** @type {const} */ (true) } : {}),
        ...(canRemember ? { remember: /** @type {const} */ (true) } : {}),
      } }, signal);
      if (answer?.approved !== true) {
        recordAll(sessionId, request, "declined");
        return no;
      }
      // The card can stay open for minutes: what changed meanwhile, on either side, still refuses.
      const fresh = await current();
      const later = refusal(fresh, await switches.read(), request);
      if (later) {
        recordAll(sessionId, request, later.result);
        return { ...no, refused: { code: later.code, error: later.error } };
      }
      /** @type {PrivateValueApproval} */
      let scope = answer.scope === "always" ? (rows ? "always" : "once") : answer.scope === "chat" ? "chat" : "once";
      // Nothing is kept for an account that is no longer the one that was asked.
      const still = account !== null && standing !== undefined && sameAccount(accountOf(fresh), account);
      if (scope === "always") {
        try {
          if (!still || !rows) throw new Error("The signed-in account changed.");
          for (const grant of await standing.grant(account, rows)) event({ kind: "always_granted", target: grant.site, field: grant.field, program: grant.command[0] });
        } catch { scope = "once"; }
      }
      if (still && canRemember && Array.isArray(answer.remember)) {
        for (const [index, fill] of request.fills.entries()) {
          if (answer.remember[index] !== true || !Array.isArray(fill.command)) continue;
          const added = await standing.remember(account, { command: fill.command, label: `${fill.field} · ${privateValueReportedTarget(shown)}`.slice(0, 200) }).catch(() => null);
          if (added) event({ kind: "command_remembered", program: added.command[0] });
        }
      }
      approvedAs(sessionId, shown, scope);
      return answer;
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
      record({ sessionId, site: fill.site, field: fill.field, source: fill.source === "paste" || fill.source === "kept" ? fill.source : "command",
        ...(typeof fill.program === "string" ? { program: fill.program } : {}), result: fill.result });
    },
    /**
     * The commands the person asked to remember, as the agent is told them so it can name one as a source in a
     * later chat: what each is for and the command. Naming one still shows its card.
     * @returns {Promise<Array<{ label: string, command: string[] }>>}
     */
    async remembered() {
      const policy = await current();
      const account = policy.enabled ? accountOf(policy) : null;
      if (!account || !standing) return [];
      const kept = await standing.read(account).catch(() => null);
      return (kept?.commands ?? []).filter((entry) => command(policy, entry.command).effect !== "deny").map((entry) => ({ label: entry.label, command: [...entry.command] }));
    },
    /** Everything Settings shows, read fresh. No value is in it. @returns {Promise<import("@openwork/types/desktop-ipc").PrivateValueSettings>} */
    async list() {
      const policy = await current(true);
      if (!policy.enabled) {
        return { enabled: false, switches: { ...SWITCHES_ON }, organization: { fills: null, commands: null, runs: null, paste: null }, always: [], kept: [], remembered: [],
          terminal: { kept: false, programs: [], commands: [] }, recent: [] };
      }
      const account = accountOf(policy);
      const kept = account && standing ? await standing.read(account).catch(() => null) : null;
      const rule = terminalRule(policy);
      const named = await sources.list().catch(() => ({ programs: [], commands: [] }));
      const enforced = rule?.effect === "deny";
      return {
        enabled: true,
        switches: await switches.read(),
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
        kept: secrets.listAllKept().map((entry) => ({
          id: JSON.stringify([entry.sessionId, entry.site, entry.label]), sessionId: entry.sessionId,
          // A key for a command is kept for that program, not for a website.
          ...(entry.site.startsWith("command:") ? { program: entry.site.slice("command:".length) } : { site: entry.site }),
          label: entry.label,
        })),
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
    async setSwitch(name, enabled) {
      if (!PRIVATE_VALUE_SWITCHES.some((entry) => entry === name) || typeof enabled !== "boolean") return { ok: false };
      const next = { ...await switches.read(), [name]: enabled };
      await switches.write(next);
      if (!enabled && name !== "commands") secrets.forgetAllKept();
      if (!enabled && name === "commands") {
        grants.remove();
        const account = accountOf(await current());
        if (account && standing) {
          const ended = await standing.revoke(account).catch(() => []);
          for (const grant of ended) event({ kind: "always_revoked", target: grant.site, field: grant.field, program: grant.command[0] });
        }
      }
      return { ok: true };
    },
    /**
     * Ends one "Always", stops keeping one value, forgets one remembered command, or lets one source back into the
     * agent's terminal. A source the organization keeps out stays out: only a general-purpose program recorded
     * whole, which is not refused, or any entry while the organization allows these programs in the terminal, can
     * be removed here.
     * @param {"always" | "kept" | "remembered" | "source"} kind @param {string} id
     */
    async remove(kind, id) {
      if (typeof id !== "string" || !id) return { ok: false };
      if (kind === "always" && id.startsWith("standing:")) {
        const account = accountOf(await current());
        if (!account || !standing) return { ok: false };
        const ended = await standing.revoke(account, id.slice("standing:".length));
        for (const grant of ended) event({ kind: "always_revoked", target: grant.site, field: grant.field, program: grant.command[0] });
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
