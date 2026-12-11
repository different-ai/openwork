import {
  AGENT_PERMISSION_EVERYONE,
  matchingAgentPermissionRule,
  resolveAgentPermissionRules,
  type AgentPermissionAction,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions";
import {
  PRIVATE_VALUE_DEFAULT_DIAL,
  PRIVATE_VALUE_RULES_MAX,
  privateValueOrgBound,
  privateValuePlacePatternError,
  privateValueSecretPatternError,
  type PrivateValueLayers,
  type PrivateValueLegacyBound,
  type PrivateValuePlace,
  type PrivateValueRule,
  type PrivateValueSecretRef,
  type resolvePrivateValueUse,
} from "@openwork/types/den/private-value-layers";

export const builtInDefault: PrivateValueRule = { id: "default", secret: "*", place: "*", dial: PRIVATE_VALUE_DEFAULT_DIAL };

export function defaultRule(rules: PrivateValueRule[]) {
  return rules.find((rule) => rule.secret === "*" && rule.place === "*");
}

export function setDefaultRule(rules: PrivateValueRule[], rule: PrivateValueRule | null, isTeam: boolean) {
  const old = defaultRule(rules);
  const routes = rules.filter((entry) => entry !== old);
  if (!rule || (!isTeam && rule.dial === PRIVATE_VALUE_DEFAULT_DIAL && !rule.locked && !rule.note)) return routes;
  if (routes.length >= PRIVATE_VALUE_RULES_MAX) return rules;
  const renamed = routes.map((r) => {
    if (r.id !== "default") return r;
    let n = 1;
    while (routes.some((other) => other.id === `route-${n}`)) n++;
    return { ...r, id: `route-${n}` };
  });
  return [{ ...rule, id: "default", secret: "*", place: "*" }, ...renamed];
}

const secretChoices = [
  { kind: "*", label: "Any private value" }, { kind: "source:", label: "From a program" },
  { kind: "named", label: "Named" }, { kind: "pasted", label: "Pasted by the member" },
] as const;
const placeChoices = [
  { kind: "*", label: "Anywhere" }, { kind: "programs", label: "Programs" }, { kind: "program:", label: "One program" },
  { kind: "sites", label: "Any website" }, { kind: "site:", label: "One website" },
  { kind: "request:", label: "Requests to a website" }, { kind: "page:", label: "Pages of a website" },
  { kind: "requests", label: "Any request" }, { kind: "pages", label: "Any page" },
] as const;
export const routeChoices = { secret: secretChoices, place: placeChoices };

export function readPattern(choice: "secret" | "place", pattern: string) {
  const kind = routeChoices[choice].find(({ kind }) => kind !== "named" && (kind.endsWith(":") ? pattern.startsWith(kind) : pattern === kind))?.kind ?? "named";
  return { kind, text: kind === "named" ? pattern : kind.endsWith(":") ? pattern.slice(kind.length) : "" };
}

export function writePattern(kind: string, text: string) {
  return kind === "named" ? text.trim() : kind.endsWith(":") ? `${kind}${text.trim()}` : kind;
}

export function ruleLabel({ secret, place }: Pick<PrivateValueRule, "secret" | "place">) {
  const value = secret === "*" ? "Any private value" : secret === "pasted" ? "Values pasted by the member"
    : secret.startsWith("source:") ? `Values from ${secret.slice(7)}` : secret;
  const { kind, text } = readPattern("place", place);
  const destinations: Record<string, string> = {
    "*": "anywhere", programs: "for programs", "program:": `for ${text}`, sites: "on any website", "site:": `on ${text}`,
    requests: "in requests to any website", "request:": `in requests to ${text}`, pages: "on pages of any website", "page:": `on pages of ${text}`,
  };
  return `${value}, ${destinations[kind] ?? place}`;
}

export function putRoute(rules: PrivateValueRule[], route: PrivateValueRule, editing: boolean): { error: string } | { rules: PrivateValueRule[] } {
  const error = privateValueSecretPatternError(route.secret) ?? privateValuePlacePatternError(route.place);
  if (error) return { error };
  if (route.secret === "*" && route.place === "*") return { error: "Choose specific values or a place. To change the default, edit Any private value, anywhere." };
  if ((route.note?.length ?? 0) > 200) return { error: "Use at most 200 characters for the note." };
  if (!editing && rules.length >= PRIVATE_VALUE_RULES_MAX) return { error: `A scope can have at most ${PRIVATE_VALUE_RULES_MAX} rules.` };
  if (!editing && rules.some((r) => r.id === route.id)) return { error: "Couldn't add this rule. Try again." };
  return { rules: editing ? rules.map((r) => r.id === route.id ? route : r) : [...rules, route] };
}

export function removeRule(rules: PrivateValueRule[], id: string) {
  return rules.filter((r) => r.id !== id);
}

export function moveRoute(rules: PrivateValueRule[], id: string, direction: -1 | 1) {
  const first = defaultRule(rules);
  const routes = rules.filter((r) => r !== first);
  const at = routes.findIndex((r) => r.id === id);
  const to = at + direction;
  if (at < 0 || to < 0 || to >= routes.length) return rules;
  [routes[to], routes[at]] = [routes[at], routes[to]];
  return first ? [first, ...routes] : routes;
}

export function ruleChanges(saved: PrivateValueRule[], draft: PrivateValueRule[]) {
  const surviving = saved.filter((r) => draft.some((d) => d.id === r.id));
  const order = draft.filter((d) => surviving.some((r) => r.id === d.id));
  const removed = saved.length - surviving.length;
  const changed = draft.filter((d) => !saved.some((r) => d.id === r.id && d.secret === r.secret && d.place === r.place && d.dial === r.dial && !!d.locked === !!r.locked && (d.note ?? "") === (r.note ?? ""))).length;
  return removed + changed + Number(surviving.some((r, i) => r.id !== order[i]?.id));
}

export function teamRuleState(everyone: PrivateValueRule[], own: PrivateValueRule | undefined, selector: Pick<PrivateValueRule, "secret" | "place">) {
  const sameRoute = everyone.filter((r) => readPattern("secret", r.secret).kind === readPattern("secret", selector.secret).kind
    && r.secret.toLowerCase() === selector.secret.toLowerCase() && r.place.toLowerCase() === selector.place.toLowerCase()).at(-1);
  const inherited = sameRoute ?? (everyone.length === 1 ? defaultRule(everyone) : undefined);
  const forSelector = (r: PrivateValueRule) => ({ ...r, secret: "*", place: "*" });
  const bound = privateValueOrgBound({
    layers: { version: 1, organization: "Everyone", everyone: inherited ? [forSelector(inherited)] : [], teams: own ? [{ name: "Team", rules: [forSelector(own)] }] : [] },
    use: { secrets: [], place: { kind: "program", command: [] } },
  });
  return { inherited, dial: bound.dial, notInForce: !!own && !!inherited?.locked && bound.by.layer === "organization" && own.dial !== bound.dial };
}

export type PreviewPolicy = { settings: AgentPermissionSettings; privateValueRules: PrivateValueRule[] };
export type PreviewTeam = PreviewPolicy & { scopeId: string; name: string };
export type PreviewRequest = { name: string; source: "command" | "pasted"; program: string; destination: PrivateValuePlace["kind"]; command: string; url: string; handsOff: boolean };

type Resolution = Parameters<typeof resolvePrivateValueUse>[0];

function commandArguments(line: string): string[] | null {
  const args: string[] = [];
  let quote = "", word = "", started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === " " && !quote) {
      if (started) args.push(word);
      word = "";
      started = false;
      continue;
    }
    started = true;
    if (char === quote) quote = "";
    else if (!quote && (char === "\"" || char === "'")) quote = char;
    else if (char === "\\" && quote !== "'" && ["\"", "'", " "].includes(line[i + 1])) word += line[++i];
    else word += char;
  }
  if (quote) return null;
  if (started) args.push(word);
  return args;
}

export function buildPreviewInput(organization: string, everyone: PreviewPolicy, teams: PreviewTeam[], request: PreviewRequest): { error: string } | { input: Resolution } {
  if (!request.name.trim()) return { error: "Enter a value name to try." };
  if (request.source === "command" && !request.program.trim()) return { error: "Enter the program that provides the value." };
  if (request.destination === "program" && !request.command.trim()) return { error: "Enter the command that uses the value." };
  if (request.destination !== "program") {
    try {
      const url = new URL(request.url);
      if (!["http:", "https:"].includes(url.protocol)) return { error: "Enter a website URL starting with https:// or http://." };
    } catch { return { error: "Enter a website URL starting with https:// or http://." }; }
  }
  const command = request.destination === "program" ? commandArguments(request.command) : [];
  if (!command) return { error: "Close the quotation marks in the command to try it." };
  const source = [request.program];
  const secret: PrivateValueSecretRef = request.source === "command"
    ? { name: request.name, source: { kind: "command", command: source }, key: `command:${JSON.stringify(source)}` }
    : { name: request.name, source: { kind: "pasted" }, key: `pasted:${request.name}` };
  const place: PrivateValuePlace = request.destination === "program" ? { kind: "program", command, workspace: "preview" }
    : request.destination === "page" ? { kind: "page", url: request.url, field: "value" } : { kind: "request", url: request.url, method: "POST" };
  const layers: PrivateValueLayers = { version: 1, organization, everyone: everyone.privateValueRules, teams: teams.map((t) => ({ name: t.name, rules: t.privateValueRules })) };
  const rules = resolveAgentPermissionRules({ everyone: { source: AGENT_PERMISSION_EVERYONE, settings: everyone.settings }, teams: teams.map((t) => ({ source: t.name, settings: t.settings })) });
  const commandRule = (action: AgentPermissionAction, command: string[]) => {
    const [program, ...args] = command;
    const lines = [command.join(" "), [program.split(/[\\/]/).at(-1), ...args].join(" ")];
    const matches = lines.map((line) => matchingAgentPermissionRule(rules, action, line));
    return rules.filter((r) => matches.includes(r)).at(-1);
  };
  const from = secret.source.kind === "command" ? commandRule("private_value_command", source) : matchingAgentPermissionRule(rules, "private_value_paste", "*");
  const to = place.kind === "program" ? commandRule("private_value_run", place.command) : matchingAgentPermissionRule(rules, "private_value_fill", place.url);
  const rule = to?.effect === "deny" ? to : from?.effect === "deny" ? from : to;
  const legacy: PrivateValueLegacyBound | null = rule && (rule.effect === "ask" || rule.effect === "deny") ? { effect: rule.effect, source: rule.source } : null;
  const shown = [request.name, request.source === "command" ? request.program : "", place.kind === "program" ? request.command : request.url];
  const limits = shown.some((v) => /[\t\r\n]/.test(v)) ? { onceOnly: "Requests with hidden characters can only be allowed once." }
    : request.source === "pasted" ? { chatOnly: "Pasted values stay in this chat." } : undefined;
  return { input: {
    layers, legacy, limits, member: { dial: "per_chat", askAnyway: [], grants: [] }, chat: { id: "preview", handsOff: request.handsOff, grants: [] }, use: { secrets: [secret], place },
  } };
}
