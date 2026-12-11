import { z } from "zod";

/** Organization and team choices, strictest first. */
export const PRIVATE_VALUE_DIALS = ["blocked", "ask_every_time", "member_chat", "member_always", "pre_approved"] as const;
/** The bound set by an organization or team. */
export type PrivateValueDial = (typeof PRIVATE_VALUE_DIALS)[number];
/** Without a matching rule the member decides. */
export const PRIVATE_VALUE_DEFAULT_DIAL: PrivateValueDial = "member_always";
/** Compact labels for the admin dial. */
export const PRIVATE_VALUE_DIAL_LABELS: Record<PrivateValueDial, string> = {
  blocked: "Blocked", ask_every_time: "Ask every time", member_chat: "One chat at most", member_always: "Member decides", pre_approved: "Allow without asking",
};
/** What members experience at each admin dial setting. */
export const PRIVATE_VALUE_DIAL_MEANS: Record<PrivateValueDial, string> = {
  blocked: "Blocked before the member is asked.",
  ask_every_time: "Asks the member before every use. Approvals are not remembered.",
  member_chat: "Members can approve for one chat at most. Nothing carries over to new chats.",
  member_always: "Members can approve once, for a chat, or always.",
  pre_approved: "Runs automatically, without asking. Members can still choose to be asked.",
};
/** A member's preferred approval lengths. */
export const PRIVATE_VALUE_MEMBER_DIALS = ["every_time", "per_chat", "remember"] as const;
/** A member's preference for the primary approval button. */
export type PrivateValueMemberDial = (typeof PRIVATE_VALUE_MEMBER_DIALS)[number];
/** The initial preference on a new computer. */
export const PRIVATE_VALUE_DEFAULT_MEMBER_DIAL: PrivateValueMemberDial = "per_chat";
/** Labels for a member's preferred approval lengths. */
export const PRIVATE_VALUE_MEMBER_DIAL_LABELS: Record<PrivateValueMemberDial, string> = {
  every_time: "Ask every time", per_chat: "Ask once per chat", remember: "Ask once, then remember",
};
/** Approval scopes, shortest first. */
export const PRIVATE_VALUE_SCOPES = ["once", "chat", "always"] as const;
/** How far a single approval reaches. */
export type PrivateValueScope = (typeof PRIVATE_VALUE_SCOPES)[number];
/** Decision layers in evaluation order. */
export const PRIVATE_VALUE_LAYER_IDS = ["organization", "team", "member", "chat"] as const;
/** One level of the decision hierarchy. */
export type PrivateValueLayerId = (typeof PRIVATE_VALUE_LAYER_IDS)[number];
/** Identifies a layer in decisions and receipts. */
export type PrivateValueLayerRef = { layer: PrivateValueLayerId; name: string };

/** Maximum rules in one organization or team list. */
export const PRIVATE_VALUE_RULES_MAX = 50;
function usablePattern(pattern: string): boolean {
  return pattern.length > 0 && pattern.length <= 300 && pattern === pattern.trim() && !/[\t\r\n]/.test(pattern) && !privateValueHiddenCharacters(pattern);
}

function hostPattern(pattern: string): boolean {
  if (pattern.startsWith("[") && pattern.endsWith("]")) {
    return /^\[[a-f\d:.]+\]$/i.test(pattern) && hostname(`https://${pattern}`) !== null;
  }
  return pattern.replace(/\.$/, "").split(".").every((label) => /^[a-z\d_*\-]+$/i.test(label));
}

/** Explains invalid destination patterns before a rule is saved. */
export function privateValuePlacePatternError(pattern: string): string | null {
  if (usablePattern(pattern)) {
    if (["*", "programs", "sites", "requests", "pages"].includes(pattern)) return null;
    const [kind, glob] = splitPattern(pattern);
    if (kind === "program" && usablePattern(glob)) return null;
    if (["site", "request", "page"].includes(kind) && hostPattern(glob)) return null;
  }
  return "Enter a destination like programs, program:deploy *, or site:*.example.com.";
}
/** Explains invalid secret patterns before a rule is saved. */
export function privateValueSecretPatternError(pattern: string): string | null {
  if (!usablePattern(pattern)) return "Enter a secret name or a source command, using * for any text (up to 300 characters).";
  if (pattern.startsWith("source:")) {
    const program = pattern.slice(7);
    if (!usablePattern(program) || /[\\/]/.test(program)) return "Use the program's file name, like source:op.";
  }
  return null;
}
/** One bounded route from a secret to a destination. */
export const privateValueRuleSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  secret: z.string().min(1).max(300).refine((v) => !privateValueSecretPatternError(v)),
  place: z.string().min(1).max(300).refine((v) => !privateValuePlacePatternError(v)),
  dial: z.enum(PRIVATE_VALUE_DIALS), locked: z.boolean().optional(), note: z.string().max(200).optional(),
}).strict();
/** A saved rule for a secret and a destination. */
export type PrivateValueRule = z.infer<typeof privateValueRuleSchema>;
/** Ordered rules within a layer, each with a unique ID. */
export const privateValueRulesSchema = z.array(privateValueRuleSchema).max(PRIVATE_VALUE_RULES_MAX).refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, "Rule IDs must be unique.");
/** Reads only valid, unique rules from stored settings. */
export function normalizePrivateValueRules(value: unknown): PrivateValueRule[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const rules: PrivateValueRule[] = [];
  for (const candidate of value) {
    const rule = privateValueRuleSchema.safeParse(candidate);
    if (!rule.success || seen.has(rule.data.id)) continue;
    seen.add(rule.data.id);
    rules.push(rule.data);
    if (rules.length === PRIVATE_VALUE_RULES_MAX) break;
  }
  return rules;
}
/** Send with value 1 when the desktop can enforce layered rules. */
export const PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER = "X-OpenWork-Private-Value-Layers";
/** The exact organization policy an enforcing desktop can read. */
export const privateValueLayersSchema = z.object({
  version: z.literal(1), organization: z.string().min(1).max(255), everyone: privateValueRulesSchema,
  teams: z.array(z.object({ name: z.string().min(1).max(255), rules: privateValueRulesSchema }).strict()).max(100),
}).strict();
/** Organization defaults and the member's own teams. */
export type PrivateValueLayers = z.infer<typeof privateValueLayersSchema>;
/** A source identity and display name, never a secret's contents. */
export type PrivateValueSecretRef = {
  key: string; name: string;
  source: { kind: "command"; command: string[] } | { kind: "pasted" } | { kind: "kept" };
};
/** Where a secret would be used. */
export type PrivateValuePlace =
  | { kind: "program"; command: string[]; workspace?: string }
  | { kind: "request"; method: string; url: string }
  | { kind: "page"; url: string; field: string };
/** The complete set of secrets for one use. */
export type PrivateValueUseRef = { secrets: PrivateValueSecretRef[]; place: PrivateValuePlace };
/** A remembered approval for one secret and one kind of place. */
export type PrivateValueGrant = { id: string; secret: string; place: string; scope: "chat" | "always"; chat?: string; workspace?: string };
/** An approval choice, including unavailable choices and their reasons. */
export type PrivateValueOffer = { scope: PrivateValueScope; label: string; covers: string; available: boolean; lockedBy?: PrivateValueLayerRef; lockedReason?: string };
/** One layer's contribution to the final decision. */
export type PrivateValueTraceStep = { layer: PrivateValueLayerRef; effect: "blocks" | "asks" | "bounds" | "allows" | "passes"; text: string; locked?: true; decisive?: true };
/** The enforced decision and its explanation for the member. */
export type PrivateValueOutcome = {
  result: "blocked" | "ask" | "auto"; by: PrivateValueLayerRef; summary: string;
  offers: PrivateValueOffer[]; suggested: PrivateValueScope; ceiling: PrivateValueScope; trace: PrivateValueTraceStep[];
  lock?: string; notice?: { tone: "neutral" | "warning"; text: string }; changedBy: string; grant?: PrivateValueGrant;
};
/** An existing agent permission that also constrains this use. */
export type PrivateValueLegacyBound = { effect: "ask" | "deny"; source: string };
/** The effective admin bound after resolving rules and legacy permissions. */
export type PrivateValueBound = { dial: PrivateValueDial; by: PrivateValueLayerRef; rule: PrivateValueRule | null; locked: boolean };

type Policy = { layers: PrivateValueLayers | null; legacy?: PrivateValueLegacyBound | null };
type Resolution = Policy & {
  member: { dial: PrivateValueMemberDial; askAnyway: readonly string[]; grants: readonly PrivateValueGrant[] };
  chat: { id: string; handsOff: boolean; grants: readonly PrivateValueGrant[] };
  use: PrivateValueUseRef;
  limits?: { onceOnly?: string; chatOnly?: string };
};
type LegacyRule = { action: "private_value_fill" | "private_value_run" | "private_value_command" | "private_value_paste"; resource: string; effect: "ask" | "deny"; source: string };

function splitPattern(pattern: string): [string, string] {
  const colon = pattern.indexOf(":");
  return colon < 0 ? [pattern, ""] : [pattern.slice(0, colon), pattern.slice(colon + 1)];
}

function hostname(url: string): string | null {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) && parsed.hostname ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function basename(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

function globMatches(pattern: string, text: string): boolean {
  const glob = pattern.toLowerCase();
  const value = text.toLowerCase();
  let p = 0, v = 0, star = -1, retry = 0;
  while (v < value.length) {
    if (glob[p] === "*") {
      star = p++;
      retry = v;
    } else if (glob[p] === value[v]) {
      p++;
      v++;
    } else if (star >= 0) {
      p = star + 1;
      v = ++retry;
    } else {
      return false;
    }
  }
  while (glob[p] === "*") p++;
  return p === glob.length;
}

function commandMatches(pattern: string, [program = "", ...args]: string[]): boolean {
  const line = (exe: string) => [exe, ...args].map((part) => /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`).join(" ");
  return globMatches(pattern, line(program)) || (program !== basename(program) && globMatches(pattern, line(basename(program))));
}

function secretMatches(pattern: string, secret: PrivateValueSecretRef): boolean {
  if (pattern === "*") return true;
  if (pattern === "pasted") return secret.source.kind !== "command";
  if (pattern.startsWith("source:")) return secret.source.kind === "command" && globMatches(pattern.slice(7), basename(secret.source.command[0] ?? ""));
  return globMatches(pattern, secret.name) || (secret.source.kind === "command" && commandMatches(pattern, secret.source.command));
}

function placeMatches(pattern: string, place: PrivateValuePlace): boolean {
  if (pattern === "*") return true;
  const [kind, glob] = splitPattern(pattern);
  if (place.kind === "program") return pattern === "programs" || (kind === "program" && commandMatches(glob, place.command));
  if (pattern === "sites" || pattern === `${place.kind}s`) return true;
  const host = hostname(place.url);
  return host !== null && (kind === "site" || kind === place.kind) && globMatches(glob, host);
}

function orgLayer(layers: PrivateValueLayers | null): PrivateValueLayerRef {
  return { layer: "organization", name: layers ? `Everyone at ${layers.organization}` : "Everyone" };
}

function defaultBound(layers: PrivateValueLayers | null): PrivateValueBound {
  return { dial: PRIVATE_VALUE_DEFAULT_DIAL, by: orgLayer(layers), rule: null, locked: false };
}

function rank(dial: PrivateValueDial): number {
  return PRIVATE_VALUE_DIALS.indexOf(dial);
}

function stricter(a: PrivateValueBound, b: PrivateValueBound): PrivateValueBound {
  if (a.dial === b.dial) return (!a.locked && b.locked) || (!a.rule && !a.locked && b.rule) ? b : a;
  return rank(a.dial) < rank(b.dial) ? a : b;
}

function lastMatch(rules: PrivateValueRule[], matches: (rule: PrivateValueRule) => boolean) {
  for (let i = rules.length - 1; i >= 0; i--) if (matches(rules[i])) return rules[i];
  return null;
}

function policyBound({ layers, legacy }: Policy, matches: (rule: PrivateValueRule) => boolean): PrivateValueBound {
  const everyone = layers && lastMatch(layers.everyone, matches);
  const org: PrivateValueBound = everyone
    ? { by: orgLayer(layers), dial: everyone.dial, rule: everyone, locked: !!everyone.locked }
    : defaultBound(layers);
  let team: PrivateValueBound | null = null;
  for (const entry of layers?.teams ?? []) {
    const rule = lastMatch(entry.rules, matches);
    const next: PrivateValueBound = !rule || (org.locked && rank(rule.dial) >= rank(org.dial))
      ? org
      : { dial: rule.dial, by: { layer: "team", name: entry.name }, rule, locked: !!rule.locked };
    team = team ? stricter(team, next) : next;
  }
  const bound = team ?? org;
  if (!legacy) return bound;
  const old: PrivateValueBound = {
    dial: legacy.effect === "deny" ? "blocked" : "ask_every_time", rule: null, locked: true,
    by: legacy.source === "Everyone" ? org.by : { layer: "team", name: legacy.source },
  };
  return stricter(old, bound);
}

function secretBounds(input: Policy & { use: PrivateValueUseRef }): PrivateValueBound[] {
  const { use } = input;
  return use.secrets.map((secret) => policyBound(input, (r) => placeMatches(r.place, use.place) && secretMatches(r.secret, secret)));
}

function combined(bounds: PrivateValueBound[], input: Policy & { use: PrivateValueUseRef }): PrivateValueBound {
  return bounds.length ? bounds.reduce(stricter) : policyBound(input, (r) => r.secret === "*" && placeMatches(r.place, input.use.place));
}

/** Resolves organization, team and legacy rules for every secret in a use. */
export function privateValueOrgBound(input: Policy & { use: PrivateValueUseRef }): PrivateValueBound {
  return combined(secretBounds(input), input);
}
function secretNames(use: PrivateValueUseRef): string {
  return use.secrets.length > 2 ? `${use.secrets.length} private values` : use.secrets.map((s) => s.name).join(" and ") || "private values";
}

function coverage(use: PrivateValueUseRef, scope: PrivateValueScope): Pick<PrivateValueOffer, "label" | "covers"> {
  const names = secretNames(use);
  const kind = use.place.kind;
  const where = privateValuePlaceName(use.place);
  if (scope === "once") return { label: "Allow once", covers: kind === "program" ? "Only this run." : kind === "request" ? "Only this request." : `Only this time on ${where}.` };
  if (scope === "chat") return {
    label: "Allow for this chat", covers: kind === "program" ? `${names} for any command in this chat. A new website still asks.` : `${names} on ${where} in this chat. Other websites still ask.`,
  };
  return {
    label: kind === "program" ? "Always allow in this workspace" : `Always allow on ${where}`,
    covers: kind === "program" ? `${names} for any command in this workspace, across chats. A new website still asks.` : `${names} on ${where}, across chats. Other websites still ask.`,
  };
}

function reaches(ceiling: PrivateValueScope, scope: PrivateValueScope): boolean {
  return PRIVATE_VALUE_SCOPES.indexOf(scope) <= PRIVATE_VALUE_SCOPES.indexOf(ceiling);
}

const you: PrivateValueLayerRef = { layer: "member", name: "You" };
const here: PrivateValueLayerRef = { layer: "chat", name: "This chat" };
const boundEffects: Record<PrivateValueDial, PrivateValueTraceStep["effect"]> = {
  blocked: "blocks", ask_every_time: "asks", member_chat: "bounds", member_always: "passes", pre_approved: "allows",
};

function decisionTrace(input: Resolution, bound: PrivateValueBound, by: PrivateValueLayerRef, summary: string, result: PrivateValueOutcome["result"]): PrivateValueTraceStep[] {
  const org = orgLayer(input.layers);
  const team: PrivateValueLayerRef = { layer: "team", name: input.layers?.teams.length === 1 ? input.layers.teams[0].name : "Your teams" };
  const boundStep: PrivateValueTraceStep = {
    layer: bound.by, effect: boundEffects[bound.dial], ...(bound.locked ? { locked: true } : {}),
    text: bound.rule || bound.locked ? `${PRIVATE_VALUE_DIAL_LABELS[bound.dial]}.${bound.rule?.note ? ` ${bound.rule.note}` : ""}` : "No organization rule. Members decide.",
  };
  const steps: PrivateValueTraceStep[] = [
    bound.by.layer === "organization" ? boundStep : { layer: org, effect: "passes", text: `The rule for ${bound.by.name} applies.` },
    bound.by.layer === "team" ? boundStep : { layer: team, effect: "passes", text: "No team rule changes the answer." },
    { layer: you, effect: "passes", text: `Your default: ${PRIVATE_VALUE_MEMBER_DIAL_LABELS[input.member.dial]}.` },
    { layer: here, effect: "passes", text: input.chat.handsOff ? "Hands-off mode is on for commands in this chat." : "Hands-off mode is off." },
  ];
  return steps.map((step) => step.layer.layer !== by.layer ? step : {
    ...step, decisive: true, effect: result === "blocked" ? "blocks" : result === "auto" ? "allows" : "asks", text: summary + (bound.rule?.note && step === boundStep ? ` ${bound.rule.note}` : ""),
  });
}

function placeNamesWebsite(place: string): boolean {
  const [kind, glob] = splitPattern(place);
  const labels = glob.replace(/\.$/, "").split(".");
  return ["site", "request", "page"].includes(kind) && labels.slice(-2).every((label) => label.length > 0 && !label.includes("*"));
}

function namesWebsite(bound: PrivateValueBound): boolean {
  return bound.dial === "pre_approved" && bound.rule !== null && placeNamesWebsite(bound.rule.place);
}

function hiddenUseText({ secrets, place }: PrivateValueUseRef): boolean {
  const destination = place.kind === "program" ? place.command : place.kind === "request" ? [place.method, place.url] : [place.url, place.field];
  return destination.some((part) => privateValueHiddenCharacters(part) > 0) || secrets.some((s) => privateValueHiddenCharacters(s.name) > 0 ||
    (s.source.kind === "command" && s.source.command.some((part) => privateValueHiddenCharacters(part) > 0)));
}

function grantAt(grants: readonly PrivateValueGrant[], key: string, destination: string, place: PrivateValuePlace): PrivateValueGrant | undefined {
  return grants.find((g) => g.place === destination && (g.secret === key || g.secret === "*") &&
    (destination !== "programs" || g.scope !== "always" || (place.kind === "program" && place.workspace !== undefined && g.workspace === place.workspace)));
}

/** Determines whether to prompt, the available choices and who decided. */
export function resolvePrivateValueUse(input: Resolution): PrivateValueOutcome {
  const { use, chat, member, limits } = input;
  const { places, unknownSite } = privateValueGrantPlaces(use.place);
  const bounds = secretBounds(input);
  const bound = combined(bounds, input);
  const onceOnly = limits?.onceOnly || (hiddenUseText(use) ? "Requests with hidden characters can only be allowed once." : unknownSite ? "OpenWork cannot tell which website this command reaches." : undefined);
  const policyCeiling = ceilings[bound.dial];
  const ceiling = onceOnly ? "once" : limits?.chatOnly && policyCeiling === "always" ? "chat" : policyCeiling;
  const lock = lockReason(bound);
  const offers: PrivateValueOffer[] = PRIVATE_VALUE_SCOPES.map((scope) => {
    const offer = { scope, ...coverage(use, scope) };
    const limit = scope !== "once" && onceOnly || scope === "always" && limits?.chatOnly;
    if (bound.dial !== "blocked" && limit) return { ...offer, available: false, lockedReason: limit };
    if (bound.dial === "blocked" || !reaches(policyCeiling, scope)) return { ...offer, available: false, lockedBy: bound.by, lockedReason: lock };
    return { ...offer, available: true };
  });
  const wanted = preferences[member.dial];
  const suggested = reaches(ceiling, wanted) ? wanted : ceiling;
  const reason = onceOnly;
  function finish(result: PrivateValueOutcome["result"], by: PrivateValueLayerRef, summary: string, grant?: PrivateValueGrant): PrivateValueOutcome {
    return {
      result, by, summary, offers, suggested, ceiling, trace: decisionTrace(input, bound, by, summary, result),
      ...(lock ? { lock } : {}), ...(reason && result !== "blocked" ? { notice: { tone: reason.toLowerCase().includes("hidden character") ? "warning" as const : "neutral" as const, text: reason } } : {}),
      changedBy: by.layer === "organization" || by.layer === "team" ? "An admin can change this in your organization's settings." : "You can change this in Settings → Permissions.",
      ...(grant ? { grant } : {}),
    };
  }
  if (bound.dial === "blocked") return finish("blocked", bound.by, `Blocked by ${bound.by.name}.`);
  if (bound.dial === "ask_every_time") return finish("ask", bound.by, `${bound.by.name} asks you every time.`);
  if (onceOnly) return finish("ask", here, onceOnly);
  if (!use.secrets.length) return finish("ask", here, "First use in this chat.");
  const askAnyway = use.secrets.some((s, i) => member.askAnyway.includes(s.key) && !(bound.dial === "pre_approved" && bounds[i].locked));
  if (askAnyway) return finish("ask", you, "You chose to be asked.");

  const standing = ceiling === "always" ? member.grants.filter((g) => g.scope === "always") : [];
  const inChat = reaches(ceiling, "chat") ? chat.grants.filter((g) => g.scope === "chat" && g.chat === chat.id) : [];
  const grants = [...standing, ...inChat];
  const covering = use.secrets.flatMap((s) => places.map((place) => ({ place, grant: grantAt(grants, s.key, place, use.place) })));
  const missingSite = covering.find(({ place, grant }) => place.startsWith("site:") && !grant)?.place.slice(5);
  const newWebsite = (host: string) => finish("ask", here, `New website (${host}) still asks.`);
  if (bound.dial === "pre_approved" && (use.place.kind === "program" || bounds.every(namesWebsite))) {
    if (use.place.kind === "program" && missingSite) return newWebsite(missingSite);
    return finish("auto", bound.by, `Allowed by ${bound.by.name}.`);
  }
  if (covering.length && covering.every((row) => row.grant)) {
    const chatGrant = covering.find((row) => row.grant?.scope === "chat")?.grant;
    return chatGrant ? finish("auto", here, "Allowed by you for this chat.", chatGrant) : finish("auto", you, "Always allowed by you.", covering[0].grant);
  }
  const handsOff = chat.handsOff && reaches(ceiling, "chat") && use.place.kind === "program";
  if (missingSite && (chat.handsOff || (use.place.kind === "program" && covering.every((row) => row.place !== "programs" || row.grant)))) return newWebsite(missingSite);
  if (handsOff && !missingSite) return finish("auto", here, "Allowed by hands-off mode in this chat.");
  return finish("ask", here, "First use in this chat.");
}
const transports = new Set(["curl", "wget", "http", "https", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "netcat", "telnet", "ftp"]);

/** Lists every destination requiring approval, flagging unreadable transport destinations. */
export function privateValueGrantPlaces(place: PrivateValuePlace): { places: string[]; unknownSite: boolean } {
  if (place.kind !== "program") {
    const host = hostname(place.url);
    return { places: host ? [`site:${host}`] : [], unknownSite: !host };
  }
  const sites = new Set<string>();
  for (const arg of place.command.slice(1)) {
    const start = arg.search(/https?:\/\//i);
    if (start < 0) continue;
    const literalHost = hostname(arg.slice(start));
    if (literalHost) sites.add(`site:${literalHost}`);
    for (const match of arg.matchAll(/https?:\/\//gi)) {
      const authority = /[^\s/?#\\]+/y;
      authority.lastIndex = match.index + match[0].length;
      const candidate = authority.exec(arg)?.[0];
      if (!candidate) continue;
      const host = hostname(match[0] + candidate);
      if (host) sites.add(`site:${host}`);
    }
  }
  const program = basename(place.command[0] ?? "").toLowerCase().replace(/\.exe$/, "");
  return { places: ["programs", ...sites], unknownSite: !sites.size && transports.has(program) };
}
/** Builds the grants for an approved use without keeping any private values. */
export function privateValueGrantsFor(use: PrivateValueUseRef, scope: PrivateValueScope, chatId: string): PrivateValueGrant[] {
  if (scope === "once" || hiddenUseText(use)) return [];
  const { places, unknownSite } = privateValueGrantPlaces(use.place);
  if (unknownSite) return [];
  return [...new Set(use.secrets.map((s) => s.key))].flatMap((secret) => places.map((place) => ({
    id: `${scope}:${secret}:${place}`, secret, place, scope,
    ...(scope === "chat" ? { chat: chatId } : {}),
    ...(scope === "always" && place === "programs" && use.place.kind === "program" && use.place.workspace !== undefined ? { workspace: use.place.workspace } : {}),
  })));
}
function genericProgramBound(input: Policy): PrivateValueBound {
  return policyBound(input, (r) => r.secret === "*" && (r.place === "*" || r.place === "programs" || /^program:\*+$/.test(r.place)));
}

function lockReason(bound: PrivateValueBound): string | undefined {
  if (bound.dial === "blocked") return `Blocked by ${bound.by.name}.`;
  if (bound.dial === "ask_every_time") return `${bound.by.name} asks you every time.`;
  if (bound.dial === "member_chat") return `${bound.by.name} limits approvals to one chat.`;
  if (bound.dial === "pre_approved" && bound.locked) return `${bound.by.name} requires allowing this without asking.`;
  return undefined;
}

const ceilings: Record<PrivateValueDial, PrivateValueScope> = {
  blocked: "once", ask_every_time: "once", member_chat: "chat", member_always: "always", pre_approved: "always",
};
const preferences: Record<PrivateValueMemberDial, PrivateValueScope> = { every_time: "once", per_chat: "chat", remember: "always" };

/** Whether hands-off mode can be enabled under the generic program bound. */
export function privateValueHandsOffBound(input: Policy): { available: boolean; lockedBy?: PrivateValueLayerRef; reason?: string } {
  const bound = genericProgramBound(input);
  return ceilings[bound.dial] === "once" ? { available: false, lockedBy: bound.by, reason: lockReason(bound) } : { available: true };
}
/** Longest member preference the generic program bound permits. */
export function privateValueMemberDialBound(input: Policy): { max: PrivateValueMemberDial; lockedBy?: PrivateValueLayerRef; reason?: string } {
  const bound = genericProgramBound(input);
  const ceiling = ceilings[bound.dial];
  return ceiling === "always" ? { max: "remember" } : { max: ceiling === "chat" ? "per_chat" : "every_time", lockedBy: bound.by, reason: lockReason(bound) };
}
/** Conservative fallback restrictions understood by older desktops. */
export function privateValueLegacyRules(layers: PrivateValueLayers): LegacyRule[] {
  const rules: LegacyRule[] = [];
  for (const { name: source, rules: entries } of [{ name: "Everyone", rules: layers.everyone }, ...layers.teams]) {
    for (const entry of entries) {
      if (rank(entry.dial) >= rank("member_always")) continue;
      const effect = entry.dial === "blocked" ? "deny" : "ask";
      const add = (action: LegacyRule["action"], resource: string) => {
        rules.push({ action, resource, effect, source });
        if (action === "private_value_fill") return;
        const folded = /[^\x20-\x7E]|['\\]/.test(resource) ? "*" : resource.replace(/[a-z]/gi, "?");
        if (folded !== resource) rules.push({ action, resource: folded, effect, source });
      };
      const [kind, glob] = splitPattern(entry.place);
      if (kind === "*" && effect === "deny" && !entry.secret.startsWith("source:") && /\s/.test(entry.secret)) {
        add("private_value_command", entry.secret);
        rules.push({ action: "private_value_paste", resource: "*", effect, source });
      } else if (kind === "*") {
        add("private_value_fill", "*");
        add("private_value_run", "*");
      } else if (kind === "programs" || kind === "program") {
        add("private_value_run", glob || "*");
      } else {
        const legacyHost = glob && !glob.replace(/^\*\./, "").includes("*") ? glob : "*";
        add("private_value_fill", legacyHost);
      }
    }
  }
  return rules.sort((a, b) => Number(a.effect === "deny") - Number(b.effect === "deny"));
}
/** Counts invisible characters that make a displayed request once-only. */
export function privateValueHiddenCharacters(text: string): number {
  return Array.from(text.matchAll(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u115F-\u1160\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu)).length;
}
/** A plain-language question naming the secrets and destination. */
export function privateValueUseQuestion(use: PrivateValueUseRef): string {
  const place = privateValuePlaceName(use.place);
  const action = use.place.kind === "program" ? `run ${place}` : use.place.kind === "request" ? `send a request to ${place}` : `fill the ${use.place.field} field on ${place}`;
  return `Use ${secretNames(use)} to ${action}?`;
}
const interpreters = /^(?:sh|bash|zsh|dash|fish|node|nodejs|bun|deno|tsx|ruby|perl|php|python\d*(?:\.\d+)?)$/i;

function programName(command: string[]): string {
  const program = basename(command[0] ?? "");
  if (!interpreters.test(program.replace(/\.exe$/i, ""))) return program;
  const script = command.slice(1).find((part) => !part.startsWith("-"));
  return script && /^[\w@%+=:,./\\-]+\.\w+$/.test(script) ? basename(script) : program;
}

/** The program or the script it runs, by file name, or a site's hostname, never a URL path. */
export function privateValuePlaceName(place: PrivateValuePlace): string {
  return place.kind === "program" ? programName(place.command) || "a program" : hostname(place.url) ?? "an unknown website";
}
/** What members experience under one rule, in the words the admin page shows. */
export function privateValueRuleMeans(rule: Pick<PrivateValueRule, "dial" | "place">): string {
  if (rule.dial !== "pre_approved") return PRIVATE_VALUE_DIAL_MEANS[rule.dial];
  if (rule.place === "*") return "Programs run automatically, without asking. A website still asks the first time, unless a rule names that website.";
  if (rule.place === "programs" || rule.place.startsWith("program:") || placeNamesWebsite(rule.place)) return PRIVATE_VALUE_DIAL_MEANS.pre_approved;
  return "A website still asks the first time. To allow one without asking, name it in a rule.";
}
