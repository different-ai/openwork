import { defaultsFor, quietSlot, type ClientApp, type Decisions } from "@openwork/ui/modules";
import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const digest = z.string().min(1);
const owner = z.union([z.literal("data:quiet/reads"), z.string().regex(/^[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,63}$/)]);
const target = /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/;
const toggle = z.strictObject({ digest, value: z.boolean() });
const choice = z.union([z.literal("openwork"), z.null(), z.strictObject({ owner, digest })]);
const overrides = z.strictObject({
  version: z.string(),
  enabled: z.record(z.string(), toggle.optional().catch(undefined)),
  choose: z.record(z.string(), choice.catch("openwork")),
});
type Overrides = z.infer<typeof overrides>;

const header = {
  selected: z.string(),
  revision: z.string(),
  provider: z.strictObject({ source: z.string(), release: z.string() }).nullable(),
};
const preferences = z.strictObject({
  ...header, format: z.literal(2), scope: z.string(), apps: z.record(id, overrides.optional().catch(undefined)),
});
const snapshot = z.strictObject({ disabled: z.array(z.string()), choose: z.record(z.string(), z.string()) });
const legacy = z.strictObject({
  ...header, apps: z.record(id, snapshot.extend({ version: z.string() })),
});
const legacyVersion = z.tuple([z.string(), snapshot, z.array(z.tuple([id, digest]))]);

function sourceOf(contribution: string) {
  const parts = contribution.split("/");
  if (parts.length === 2) return parts[0];
  if (parts.length === 4 || parts.length === 5) return parts[1];
}

function update(saved: Overrides, sources: Map<string, string>, before: Decisions, after: Decisions) {
  const wasOff = new Set(before.disabled);
  const off = new Set(after.disabled);
  for (const key of new Set([...wasOff, ...off])) {
    if (wasOff.has(key) === off.has(key)) continue;
    const source = sourceOf(key);
    const digest = source && sources.get(source);
    if (digest) saved.enabled[key] = { digest, value: !off.has(key) };
  }
  for (const key of new Set([...Object.keys(before.choose), ...Object.keys(after.choose)])) {
    const next = after.choose[key];
    if (next === before.choose[key] || !target.test(key)) continue;
    if (next === undefined || next === "openwork") saved.choose[key] = next ?? null;
    else {
      const digest = sources.get(next.split("/")[0]);
      saved.choose[key] = digest && owner.safeParse(next).success ? { owner: next, digest } : "openwork";
    }
  }
  return saved;
}

function migrate(app: z.infer<typeof legacy>["apps"][string]) {
  const [version, defaults, entries] = legacyVersion.parse(JSON.parse(app.version));
  const sources = new Map(entries);
  if (sources.size !== entries.length) throw new Error("Duplicate source.");
  return update({ version, enabled: {}, choose: {} }, sources, defaults, app);
}

export function readPreferences(raw: string, scope: string): z.infer<typeof preferences> {
  const empty = { format: 2, scope, selected: "", revision: "default", provider: null, apps: {} } as const;
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw);
    const current = preferences.safeParse(value);
    if (current.success) return current.data.scope === scope ? current.data : empty;
    const prior = legacy.parse(value);
    const apps: Record<string, Overrides> = {};
    for (const [key, app] of Object.entries(prior.apps)) {
      try { apps[key] = migrate(app); } catch { continue; }
    }
    return { ...prior, format: 2, scope, apps };
  } catch { return empty; }
}

export function appPreferences(app: ClientApp, prior?: Overrides, local = false) {
  const saved: Overrides = prior?.version === app.version ? prior : { version: app.version, enabled: {}, choose: {} };
  const sources = new Map(app.sources.map(source => [source.id, source.digest]));
  if (local) sources.set(quietSlot.id, quietSlot.digest);
  const defaults = defaultsFor(app);
  const disabled = new Set(defaults.disabled);
  for (const [key, entry] of Object.entries(saved.enabled)) {
    const source = sourceOf(key);
    if (!entry || !source || sources.get(source) !== entry.digest) continue;
    if (entry.value) disabled.delete(key);
    else disabled.add(key);
  }
  const choose = { ...defaults.choose };
  for (const [key, pin] of Object.entries(saved.choose)) {
    if (!target.test(key)) continue;
    if (pin === null) delete choose[key];
    else if (pin === "openwork" || sources.get(pin.owner.split("/")[0]) !== pin.digest) choose[key] = "openwork";
    else choose[key] = pin.owner;
  }
  const edits = { disabled: [...disabled].sort(), choose };
  return { edits, save: (next: Decisions) => update(saved, sources, edits, next) };
}
