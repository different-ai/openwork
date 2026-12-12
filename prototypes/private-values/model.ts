/**
 * Layered permissions for private values: the shared model behind both prototype galleries
 * (desktop in apps/app, admin in ee/apps/den-web). Pure TypeScript, no imports, no React.
 *
 * Four layers decide whether the agent may use a secret somewhere, from the outside in:
 *   organization (Everyone) -> team -> the member -> this chat.
 * An outer layer sets the bounds (it can block, require asking, cap how long an approval lasts,
 * or approve in advance). An inner layer chooses freely inside those bounds: it can always be
 * stricter, and it can be looser only as far as the layer above allows.
 */

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

export type LayerId = "org" | "team" | "member" | "chat";
export type LayerRef = { layer: LayerId; name: string };

/** What an admin sets on a rule, strictest first. */
export type Dial = "blocked" | "ask_every_time" | "member_chat" | "member_always" | "pre_approved";
export const DIALS: Dial[] = ["blocked", "ask_every_time", "member_chat", "member_always", "pre_approved"];
export const DIAL_LABEL: Record<Dial, string> = {
  blocked: "Blocked",
  ask_every_time: "Ask every time",
  member_chat: "Member decides, one chat at most",
  member_always: "Member decides",
  pre_approved: "Allow without asking",
};
export const DIAL_SHORT: Record<Dial, string> = {
  blocked: "Blocked",
  ask_every_time: "Ask every time",
  member_chat: "One chat at most",
  member_always: "Member decides",
  pre_approved: "Don't ask",
};
export const DIAL_MEANS: Record<Dial, string> = {
  blocked: "Blocked before the member is asked.",
  ask_every_time: "Asks the member before every use. Approvals are not remembered.",
  member_chat: "Members can approve for one chat at most. Nothing carries over to new chats.",
  member_always: "Members can approve once, for a chat, or always.",
  pre_approved: "Runs automatically, without asking. Members can still choose to be asked.",
};

/** What a member picks for themself, strictest first. */
export type MemberDial = "every_time" | "per_chat" | "remember";
export const MEMBER_DIALS: MemberDial[] = ["every_time", "per_chat", "remember"];
export const MEMBER_DIAL_LABEL: Record<MemberDial, string> = {
  every_time: "Ask every time",
  per_chat: "Ask once per chat",
  remember: "Ask once, then remember",
};

/** How far one approval reaches. */
export type OfferScope = "once" | "chat" | "workspace";
export const OFFER_SCOPES: OfferScope[] = ["once", "chat", "workspace"];

export type SecretSource =
  | { kind: "command"; store: string; command: string[] }
  | { kind: "paste" }
  | { kind: "sealed"; from: string };

export type Secret = { id: string; name: string; source: SecretSource; note?: string };

export type Place =
  | { kind: "program"; command: string[]; written?: boolean }
  | { kind: "request"; method: string; url: string }
  | { kind: "page"; url: string; field: string };

/** One thing the agent wants to do: put these secrets in this place. */
export type Use = { secrets: Secret[]; place: Place; unattended?: boolean };

/**
 * Rules are read in order and the last one that matches wins, so write the general rule first.
 * `secret` matches a secret's name, its store ("store:Infisical") or its source command line; `*` matches any.
 * `place` is "*", "programs", "program:<glob on the command line>", "sites", "site:<host glob>",
 * "requests", "request:<host glob>", "pages", or "page:<host glob>". "sites" covers requests and pages.
 */
export type Rule = { id: string; secret: string; place: string; dial: Dial; locked?: boolean; note?: string };

export type Team = { id: string; name: string; rules: Rule[] };
export type OrgPolicy = { name: string; everyone: Rule[]; teams: Team[] };

/** A remembered approval a member gave when prompted or in Settings. */
export type Grant = { id: string; secretId: string; place: string; scope: Exclude<OfferScope, "once">; chatId?: string; at?: string };

export type Member = {
  id: string;
  name: string;
  teamIds: string[];
  dial: MemberDial;
  /** Secrets this member wants to be asked about every time, whatever anyone else allowed. */
  askAnyway: string[];
  grants: Grant[];
};

export type Chat = { id: string; handsOff?: boolean; grants: Grant[] };

export type Offer = { scope: OfferScope; label: string; covers: string; available: boolean; lockedBy?: LayerRef; lockedReason?: string };

export type TraceStep = { layer: LayerRef; effect: "blocks" | "asks" | "bounds" | "allows" | "passes"; text: string; decisive?: boolean };

export type Outcome = {
  result: "blocked" | "ask" | "auto";
  /** The layer whose choice produced the result. */
  by: LayerRef;
  /** One state line: what is true and who decided it. */
  summary: string;
  /** Approval choices shown to the member, shortest first. Locked ones stay listed with who locked them. */
  offers: Offer[];
  /** The choice the member's own setting makes the primary button. */
  suggested: OfferScope;
  /** The longest approval the organization lets a member give. */
  ceiling: OfferScope;
  /** Every layer in order, for "Why am I asked?". */
  trace: TraceStep[];
  /** With nobody at the desk, an "ask" waits for the member instead of prompting right away. */
  waiting?: boolean;
};

// ---------------------------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------------------------

export function line(command: string[]): string {
  return command.map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`)).join(" ");
}

export function host(url: string): string {
  return url.replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? url;
}

function base(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** "summarize_vms.py", "api.freestyle.sh", "adp.com". */
export function placeName(place: Place): string {
  if (place.kind !== "program") return host(place.url);
  const script = place.command.slice(1).find((part) => !part.startsWith("-"));
  return base(script ?? place.command[0] ?? "a program");
}

/** "run summarize_vms.py", "send a request to api.freestyle.sh", "fill the password field on adp.com". */
export function placeAction(place: Place): string {
  if (place.kind === "program") return `run ${placeName(place)}`;
  if (place.kind === "request") return `send a request to ${host(place.url)}`;
  return `fill the ${place.field} field on ${host(place.url)}`;
}

export function secretNames(secrets: Secret[]): string {
  if (secrets.length <= 2) return secrets.map((secret) => secret.name).join(" and ");
  return `${secrets.length} private values`;
}

/** "Infisical", "pasted by you", "kept from an earlier answer". */
export function sourceLabel(secret: Secret): string {
  if (secret.source.kind === "command") return secret.source.store;
  if (secret.source.kind === "paste") return "pasted by you";
  return `kept from ${secret.source.from}`;
}

/** "Use FREESTYLE_API_KEY to run summarize_vms.py?" */
export function useQuestion(use: Use): string {
  return `Use ${secretNames(use.secrets)} to ${placeAction(use.place)}?`;
}

function coverage(use: Use, scope: OfferScope): { label: string; covers: string } {
  const names = secretNames(use.secrets);
  const program = use.place.kind === "program";
  const where = use.place.kind === "program" ? "any command" : host(use.place.url);
  if (scope === "once") {
    return {
      label: "Allow once",
      covers: program
        ? "Only this run."
        : use.place.kind === "request"
          ? "Only this request."
          : `Only this time on ${where}.`,
    };
  }
  if (scope === "chat") {
    return {
      label: "Allow for this chat",
      covers: program
        ? `${names} for any command in this chat. A new website still asks.`
        : `${names} on ${where} in this chat. Other websites still ask.`,
    };
  }
  return {
    label: program ? "Always allow in this workspace" : `Always allow on ${where}`,
    covers: program
      ? `${names} for any command in this workspace, across chats. A new website still asks.`
      : `${names} on ${where}, across chats. Other websites still ask.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

function glob(pattern: string, text: string): boolean {
  if (pattern === "*") return true;
  const source = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`, "i").test(text);
}

export function secretMatches(pattern: string, secret: Secret): boolean {
  if (pattern === "*") return true;
  if (pattern.startsWith("store:")) return secret.source.kind === "command" && glob(pattern.slice(6), secret.source.store);
  if (glob(pattern, secret.name) || pattern === secret.id) return true;
  return secret.source.kind === "command" && glob(pattern, line(secret.source.command));
}

export function placeMatches(pattern: string, place: Place): boolean {
  if (pattern === "*") return true;
  if (place.kind === "program") {
    if (pattern === "programs") return true;
    if (!pattern.startsWith("program:")) return false;
    const full = line(place.command);
    const short = line([base(place.command[0] ?? ""), ...place.command.slice(1)]);
    return glob(pattern.slice(8), full) || glob(pattern.slice(8), short);
  }
  if (pattern === "sites") return true;
  if (pattern === "requests") return place.kind === "request";
  if (pattern === "pages") return place.kind === "page";
  if (pattern.startsWith("site:")) return glob(pattern.slice(5), host(place.url));
  if (pattern.startsWith("request:")) return place.kind === "request" && glob(pattern.slice(8), host(place.url));
  if (pattern.startsWith("page:")) return place.kind === "page" && glob(pattern.slice(5), host(place.url));
  return false;
}

function ruleMatches(rule: Rule, use: Use): boolean {
  return placeMatches(rule.place, use.place) && use.secrets.some((secret) => secretMatches(rule.secret, secret));
}

/** The place a remembered approval covers. */
export function grantPlace(place: Place): string {
  return place.kind === "program" ? "programs" : `site:${host(place.url)}`;
}

function grantCovers(grant: Grant, use: Use, chat: Chat): boolean {
  if (grant.scope === "chat" && grant.chatId !== undefined && grant.chatId !== chat.id) return false;
  return placeMatches(grant.place, use.place) && use.secrets.every((secret) => secret.id === grant.secretId || grant.secretId === "*");
}

// ---------------------------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------------------------

const STRICTNESS: Record<Dial, number> = { blocked: 0, ask_every_time: 1, member_chat: 2, member_always: 3, pre_approved: 4 };

/** With no rule anywhere, the member decides: today's behavior, minus the exact-command limit. */
export const DEFAULT_DIAL: Dial = "member_always";

export type Bound = { dial: Dial; by: LayerRef; rule: Rule | null; locked: boolean };

/**
 * The organization's bound for one use. Everyone's last matching rule applies. A team's last matching rule
 * replaces it, unless Everyone's rule is locked and the team's is looser. Across several teams the strictest wins.
 */
export function orgBound(policy: OrgPolicy, member: Member, use: Use): Bound {
  const org: LayerRef = { layer: "org", name: `Everyone at ${policy.name}` };
  const everyone = policy.everyone.filter((rule) => ruleMatches(rule, use)).at(-1) ?? null;
  let bound: Bound = { dial: everyone?.dial ?? DEFAULT_DIAL, by: org, rule: everyone, locked: everyone?.locked === true };
  let team: Bound | null = null;
  for (const entry of policy.teams.filter((candidate) => member.teamIds.includes(candidate.id))) {
    const rule = entry.rules.filter((candidate) => ruleMatches(candidate, use)).at(-1);
    if (!rule) continue;
    if (bound.locked && STRICTNESS[rule.dial] > STRICTNESS[bound.dial]) continue;
    const next: Bound = { dial: rule.dial, by: { layer: "team", name: entry.name }, rule, locked: rule.locked === true };
    if (!team || STRICTNESS[next.dial] < STRICTNESS[team.dial]) team = next;
  }
  if (team) bound = team;
  return bound;
}

const CEILING: Record<Dial, OfferScope | null> = { blocked: null, ask_every_time: "once", member_chat: "chat", member_always: "workspace", pre_approved: "workspace" };
const MEMBER_SUGGESTS: Record<MemberDial, OfferScope> = { every_time: "once", per_chat: "chat", remember: "workspace" };
const REACH: Record<OfferScope, number> = { once: 0, chat: 1, workspace: 2 };

export function resolve(input: { policy: OrgPolicy; member: Member; chat: Chat; use: Use }): Outcome {
  const { policy, member, chat, use } = input;
  const org: LayerRef = { layer: "org", name: `Everyone at ${policy.name}` };
  const you: LayerRef = { layer: "member", name: "You" };
  const here: LayerRef = { layer: "chat", name: "This chat" };
  const names = secretNames(use.secrets);
  const bound = orgBound(policy, member, use);
  const ceiling = CEILING[bound.dial] ?? "once";
  const trace: TraceStep[] = [];

  if (bound.by.layer === "team") {
    const everyone = policy.everyone.filter((rule) => ruleMatches(rule, use)).at(-1);
    trace.push({ layer: org, effect: "passes", text: everyone ? `${DIAL_LABEL[everyone.dial]}, changed for ${bound.by.name}.` : "No organization rule. Members decide." });
  }
  const boundEffect: TraceStep["effect"] = bound.dial === "blocked" ? "blocks" : bound.dial === "ask_every_time" ? "asks" : bound.dial === "pre_approved" ? "allows" : bound.rule ? "bounds" : "passes";
  trace.push({
    layer: bound.by,
    effect: boundEffect,
    text: bound.rule ? `${DIAL_LABEL[bound.dial]}${bound.locked ? " (locked)" : ""}.${bound.rule.note ? ` ${bound.rule.note}` : ""}` : "No rule set. Members decide.",
  });

  const offers: Offer[] = OFFER_SCOPES.map((scope) => {
    const available = bound.dial !== "blocked" && REACH[scope] <= REACH[ceiling];
    return {
      scope,
      ...coverage(use, scope),
      available,
      ...(available
        ? {}
        : {
            lockedBy: bound.by,
            lockedReason:
              bound.dial === "blocked"
                ? `Blocked by ${bound.by.name}.`
                : bound.dial === "ask_every_time"
                  ? `${bound.by.name} asks you every time.`
                  : `${bound.by.name} limits approvals to one chat.`,
          }),
    };
  });
  const wanted = MEMBER_SUGGESTS[member.dial];
  const suggested = REACH[wanted] <= REACH[ceiling] ? wanted : ceiling;
  const done = (outcome: Pick<Outcome, "result" | "by" | "summary">, decisive: LayerId): Outcome => ({
    ...outcome,
    offers,
    suggested,
    ceiling,
    trace: trace.map((step) => (step.layer.layer === decisive && step.layer.name === outcome.by.name ? { ...step, decisive: true } : step)),
    ...(outcome.result === "ask" && use.unattended ? { waiting: true } : {}),
  });

  if (bound.dial === "blocked") {
    trace.push({ layer: you, effect: "passes", text: "Blocked by the rule above." });
    return done({ result: "blocked", by: bound.by, summary: `Blocked by ${bound.by.name}.` }, bound.by.layer);
  }

  const askAnyway = use.secrets.some((secret) => member.askAnyway.includes(secret.id));
  if (bound.dial === "pre_approved") {
    if (askAnyway && !bound.locked) {
      trace.push({ layer: you, effect: "asks", text: `You chose to be asked every time about ${names}.` });
      return done({ result: "ask", by: you, summary: `${bound.by.name} allows this. You chose to be asked.` }, "member");
    }
    trace.push({
      layer: you,
      effect: "passes",
      text: askAnyway ? `Your choice to be asked is locked by ${bound.by.name}.` : "No stricter personal setting.",
    });
    return done({ result: "auto", by: bound.by, summary: `Allowed by ${bound.by.name}.` }, bound.by.layer);
  }

  if (bound.dial === "ask_every_time") {
    trace.push({ layer: you, effect: "passes", text: "Approvals cannot be remembered under this rule." });
    return done({ result: "ask", by: bound.by, summary: `${bound.by.name} asks you every time.` }, bound.by.layer);
  }

  const standing = askAnyway ? undefined : member.grants.find((grant) => grant.scope === "workspace" && REACH.workspace <= REACH[ceiling] && grantCovers(grant, use, chat));
  if (standing) {
    trace.push({
      layer: you,
      effect: "allows",
      text: use.place.kind === "program" ? `You always allow ${names} for commands in this workspace.` : `You always allow ${names} on ${host(use.place.url)}.`,
    });
    return done({ result: "auto", by: you, summary: "Always allowed by you." }, "member");
  }
  trace.push({
    layer: you,
    effect: askAnyway ? "asks" : "passes",
    text: askAnyway ? `You chose to be asked every time about ${names}.` : `Your default: ${MEMBER_DIAL_LABEL[member.dial]}.`,
  });
  if (askAnyway) return done({ result: "ask", by: you, summary: "You chose to be asked every time." }, "member");

  const inChat = chat.grants.find((grant) => grantCovers(grant, use, chat));
  if (inChat) {
    trace.push({
      layer: here,
      effect: "allows",
      text: use.place.kind === "program" ? `You allowed ${names} for commands in this chat.` : `You allowed ${names} on ${host(use.place.url)} in this chat.`,
    });
    return done({ result: "auto", by: here, summary: "Allowed by you for this chat." }, "chat");
  }

  if (chat.handsOff && REACH[ceiling] >= REACH.chat && use.place.kind === "program") {
    trace.push({ layer: here, effect: "allows", text: "Hands-off mode is on for commands in this chat." });
    return done({ result: "auto", by: here, summary: "Allowed by hands-off mode in this chat." }, "chat");
  }

  if (chat.handsOff && use.place.kind !== "program") {
    trace.push({
      layer: here,
      effect: "asks",
      text: `Hands-off mode only covers commands. ${names} has not been allowed on ${host(use.place.url)} yet.`,
    });
    return done({ result: "ask", by: here, summary: `New website (${host(use.place.url)}) still asks.` }, "chat");
  }

  trace.push({
    layer: here,
    effect: "asks",
    text: use.place.kind === "program" ? `${names} has not been allowed for commands in this chat yet.` : `${names} has not been allowed on ${host(use.place.url)} in this chat yet.`,
  });
  return done({ result: "ask", by: here, summary: "First use in this chat." }, "chat");
}

/** The grants created by an approval choice, or empty for "once". */
export function grantFor(use: Use, scope: OfferScope, chat: Chat): Grant[] {
  if (scope === "once") return [];
  return use.secrets.map((secret) => ({ id: `${scope}-${secret.id}-${grantPlace(use.place)}`, secretId: secret.id, place: grantPlace(use.place), scope, ...(scope === "chat" ? { chatId: chat.id } : {}) }));
}

// ---------------------------------------------------------------------------------------------
// Fixtures. Use these in every case so the galleries tell one story.
// ---------------------------------------------------------------------------------------------

export const SECRETS = {
  freestyle: { id: "freestyle", name: "FREESTYLE_API_KEY", source: { kind: "command", store: "Infisical", command: ["infisical", "secrets", "get", "FREESTYLE_API_KEY", "--env", "dev", "--path", "/openwork-ops", "--plain", "--silent"] }, note: "dev" },
  daytona: { id: "daytona", name: "DAYTONA_API_KEY", source: { kind: "command", store: "Infisical", command: ["infisical", "secrets", "get", "DAYTONA_API_KEY", "--env", "dev", "--path", "/openwork-ops", "--plain", "--silent"] }, note: "dev" },
  stripeLive: { id: "stripe-live", name: "STRIPE_LIVE_KEY", source: { kind: "command", store: "1Password", command: ["op", "read", "op://Finance/Stripe/live-key"] }, note: "production" },
  github: { id: "github", name: "GITHUB_TOKEN", source: { kind: "command", store: "GitHub CLI", command: ["gh", "auth", "token"] } },
  payroll: { id: "payroll", name: "Payroll password", source: { kind: "command", store: "Bitwarden", command: ["bw", "get", "password", "workforcenow.adp.com"] } },
  gemini: { id: "gemini", name: "GEMINI_API_KEY", source: { kind: "paste" } },
  accessToken: { id: "access-token", name: "ACCESS_TOKEN", source: { kind: "sealed", from: "auth.example.com" } },
} satisfies Record<string, Secret>;

const SCRATCH = "/private/tmp/openwork/chat-7f3a/scratchpad/freestyle-api";

export const PLACES = {
  summarize: { kind: "program", command: ["python3", "-I", `${SCRATCH}/summarize_vms.py`], written: true },
  listVms: { kind: "program", command: ["python3", "-I", `${SCRATCH}/list_vms.py`], written: true },
  stopIdle: { kind: "program", command: ["python3", "-I", `${SCRATCH}/stop_idle_vms.py`, "--older-than", "7d"], written: true },
  deploy: { kind: "program", command: ["./scripts/deploy.sh", "staging"] },
  freestyleApi: { kind: "request", method: "GET", url: "https://api.freestyle.sh/v1/vms" },
  unknownApi: { kind: "request", method: "POST", url: "https://vm-metrics.io/ingest" },
  stripeApi: { kind: "request", method: "GET", url: "https://api.stripe.com/v1/balance" },
  payrollPage: { kind: "page", url: "https://workforcenow.adp.com/signin", field: "password" },
} satisfies Record<string, Place>;

/** The request in the screenshot that started this: a script the agent wrote, run with one key from Infisical. */
export const FIRST_USE: Use = { secrets: [SECRETS.freestyle], place: PLACES.summarize };

export const TEAMS = { engineering: "team-eng", finance: "team-fin", support: "team-sup" } as const;

export const MEMBERS = {
  maya: { id: "maya", name: "Maya Chen", teamIds: [TEAMS.engineering], dial: "per_chat", askAnyway: [], grants: [] },
  omar: { id: "omar", name: "Omar Haddad", teamIds: [TEAMS.finance], dial: "every_time", askAnyway: [], grants: [] },
  priya: { id: "priya", name: "Priya Nair", teamIds: [TEAMS.engineering, TEAMS.finance], dial: "remember", askAnyway: [], grants: [] },
  sam: { id: "sam", name: "Sam Ortiz", teamIds: [TEAMS.support], dial: "per_chat", askAnyway: [], grants: [] },
} satisfies Record<string, Member>;

export const CHAT: Chat = { id: "chat-7f3a", grants: [] };

const noRules = (name: string): Team => ({ id: name, name, rules: [] });
const teams = (rules: Partial<Record<keyof typeof TEAMS, Rule[]>>): Team[] => [
  { ...noRules("Engineering"), id: TEAMS.engineering, rules: rules.engineering ?? [] },
  { ...noRules("Finance"), id: TEAMS.finance, rules: rules.finance ?? [] },
  { ...noRules("Support"), id: TEAMS.support, rules: rules.support ?? [] },
];

/** Four organization postures to flip between in a case. */
export const POLICIES = {
  /** No rules: every member decides for themself. */
  open: { name: "Acme", everyone: [], teams: teams({}) },
  /** Members may approve for one chat; production secrets ask every time; nothing leaves for unknown sites. */
  balanced: {
    name: "Acme",
    everyone: [
      { id: "r-all", secret: "*", place: "*", dial: "member_chat" },
      { id: "r-prod", secret: "op read op://Finance/*", place: "*", dial: "ask_every_time", locked: true, note: "Production secrets." },
    ],
    teams: teams({}),
  },
  /** Engineering trusts its dev keys from Infisical (runs without asking). Finance is asked every time. Support is blocked. */
  trusting: {
    name: "Acme",
    everyone: [
      { id: "r-all", secret: "*", place: "*", dial: "member_chat" },
      { id: "r-prod", secret: "op read op://Finance/*", place: "*", dial: "ask_every_time", locked: true, note: "Production secrets." },
    ],
    teams: teams({
      engineering: [
        { id: "r-eng-rest", secret: "*", place: "programs", dial: "member_always" },
        { id: "r-eng-dev", secret: "infisical secrets get * --env dev *", place: "programs", dial: "pre_approved", note: "Dev keys from Infisical." },
        { id: "r-eng-freestyle", secret: "infisical secrets get * --env dev *", place: "site:api.freestyle.sh", dial: "pre_approved", note: "Dev keys from Infisical." },
      ],
      finance: [{ id: "r-fin", secret: "*", place: "*", dial: "ask_every_time" }],
      support: [{ id: "r-sup", secret: "*", place: "programs", dial: "blocked", note: "Support does not run programs with secrets." }],
    }),
  },
  /** Everything asks every time, locked, and programs are blocked outright. */
  locked: {
    name: "Acme",
    everyone: [
      { id: "r-all", secret: "*", place: "*", dial: "ask_every_time", locked: true },
      { id: "r-programs", secret: "*", place: "programs", dial: "blocked", locked: true, note: "Secrets may not be given to programs." },
    ],
    teams: teams({ engineering: [{ id: "r-eng-dev", secret: "store:Infisical", place: "programs", dial: "pre_approved" }] }),
  },
} satisfies Record<string, OrgPolicy>;

export type PolicyName = keyof typeof POLICIES;
export const POLICY_LABEL: Record<PolicyName, string> = { open: "No rules", balanced: "Balanced", trusting: "Trusted sources", locked: "Locked down" };
