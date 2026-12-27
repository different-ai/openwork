import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { discover } from "./extension-points.mjs";

export const repository = fileURLToPath(new URL("../", import.meta.url));
export const folders = {
  desktop: "apps/app/src/react-app/kernel/mods",
  server: "apps/server/src/mods",
  gateway: "ee/apps/gateway/src/mods",
  den: "ee/apps/den-api/src/mods",
};
const hosts = Object.keys(folders);
const manifest = "extensions/installed.json";
const recipes = "extensions/recipes";
const hash = text => createHash("sha256").update(text).digest("hex");
const serialize = value => JSON.stringify(value, null, 2) + "\n";
const validId = id => typeof id === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(id) && !["installed", "kit"].includes(id);
const version = value => Number.isSafeInteger(value) && value > 0;
const modulePath = (id, host) => `${folders[host]}/mod-${id}.ts`;
const recipePath = (id, revision, host) => `${recipes}/${id}/${revision}/${host}.ts.txt`;
const idsFor = (rows, host) => rows.filter(row => row.enabled && row.hosts.includes(host)).map(row => row.id);

function index(ids) {
  const imports = ids.map((id, i) => `import source${i} from "./mod-${id}.js";\n`).join("");
  return `import { compose } from "./kit.js";\n${imports}\nexport default compose([${ids.map((_, i) => `source${i}`).join(", ")}]);\n`;
}

function checkSource(text) {
  if (typeof text !== "string" || !text.trim() || !text.isWellFormed() || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text.replaceAll("\r\n", "\n")) || Buffer.byteLength(text) > 65536) {
    throw new Error("Expected a nonempty UTF-8 source file up to 64 KiB");
  }
  return text;
}

function files(root) {
  const base = realpathSync(root);
  function path(name, directory = false) {
    let current = base;
    const parts = name.split("/");
    for (const [i, part] of parts.entries()) {
      if (!/^[a-z0-9.-]+$/.test(part) || part === "." || part === "..") throw new Error("Invalid source path");
      current = join(current, part);
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (directory || i < parts.length - 1) {
        if (!stat?.isDirectory()) throw new Error(`Missing or unsafe directory: ${name}`);
      } else if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)) {
        throw new Error(`Unsafe or oversized source: ${name}`);
      }
    }
    return current;
  }
  function read(name) {
    const current = path(name);
    if (!lstatSync(current, { throwIfNoEntry: false })) return null;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(current));
  }
  function replace(name, before, after) {
    if (read(name) !== before) throw new Error(`Source changed during apply: ${name}`);
    const current = path(name);
    if (after === null) return rmSync(current);
    const temp = `${current}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, after, { flag: "wx", mode: lstatSync(current, { throwIfNoEntry: false })?.mode ?? 0o644 });
      renameSync(temp, current);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return { path, read, replace, list: name => readdirSync(path(name, true)).sort() };
}

function gitText(inputs, args) {
  const dir = mkdtempSync(join(tmpdir(), "extension-review-"));
  try {
    for (const [file, text] of Object.entries(inputs)) writeFileSync(join(dir, file), text);
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 2 ** 21 });
    if (result.error || result.status === null || result.status < 0 || result.status > (args[0] === "merge-file" ? 127 : 1)) {
      throw new Error("Git could not prepare the source comparison");
    }
    return { text: result.stdout, conflict: result.status !== 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function slots(keys) {
  if (!Array.isArray(keys) || keys.some(key => typeof key !== "string" || !/^[a-z][\w.:-]{0,159}$/.test(key))) {
    throw new Error("Invalid exclusive binding names");
  }
  return keys;
}

function claims(io, id, revision) {
  return slots(JSON.parse(io.read(`${recipes}/${id}/${revision}/exclusive.json`) ?? "[]"));
}

function installation(io) {
  const content = io.read(manifest);
  const rows = JSON.parse(content);
  if (!Array.isArray(rows) || rows.length > 256 || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error("Invalid installed extension list");
  }
  for (const row of rows) {
    slots(row.exclusive);
    if (!validId(row.id) || !(version(row.revision) || row.revision === null) || typeof row.enabled !== "boolean"
      || !Array.isArray(row.hosts) || !row.hosts.length || row.hosts.some(host => !hosts.includes(host))
      || new Set(row.hosts).size !== row.hosts.length || !/^[a-f0-9]{64}$/.test(row.base)) {
      throw new Error("Invalid installed extension");
    }
  }
  return { rows, content };
}

function sources(io, id, revision, targets) {
  if (!validId(id) || (revision !== undefined && !version(revision))) throw new Error("Invalid extension ID or revision");
  const modules = {};
  for (const host of targets) {
    const text = io.read(revision ? recipePath(id, revision, host) : modulePath(id, host));
    if (text !== null) modules[host] = checkSource(text);
  }
  if (!Object.keys(modules).length || (!revision && Object.keys(modules).length !== targets.length)) throw new Error("Missing source");
  return modules;
}

export function catalog(root = repository) {
  const io = files(root);
  const { rows } = installation(io);
  return {
    installed: rows.map(({ id, enabled, hosts, revision, base, exclusive }) => ({
      id, enabled, hosts, revision, exclusive, modified: hash(serialize(sources(io, id, undefined, hosts))) !== base,
    })),
    available: io.list(recipes).filter(validId).flatMap(id =>
      io.list(`${recipes}/${id}`).filter(name => /^[1-9]\d*$/.test(name)).map(name => ({
        id, revision: Number(name), hosts: Object.keys(sources(io, id, Number(name), hosts)), exclusive: claims(io, id, Number(name)),
      }))),
  };
}

export function points(filters = {}, root = repository) {
  return discover(filters, folders, files(root), catalog(root));
}

export function inspect({ id, revision }, root = repository) {
  const io = files(root);
  if (revision !== undefined) return sources(io, id, revision, hosts);
  const row = installation(io).rows.find(item => item.id === id);
  if (!row) throw new Error("Specify a recipe revision or an installed extension");
  return sources(io, id, undefined, row.hosts);
}

function prepare(io, { id, revision, enabled, source }) {
  if (!validId(id) || [revision, enabled, source].filter(value => value !== undefined).length !== 1) {
    throw new Error("Supply an ID and exactly one of revision, enabled or source");
  }
  const { rows, content } = installation(io);
  const previous = rows.find(row => row.id === id);
  const local = previous ? sources(io, id, undefined, previous.hosts) : {};
  const next = previous ? { ...previous } : { id, revision: null, enabled: true, exclusive: [] };
  const updated = { ...local };
  const conflicts = [];
  if (enabled !== undefined) {
    if (!previous || typeof enabled !== "boolean") throw new Error("Expected an installed extension and a boolean");
    next.enabled = enabled;
  } else if (source !== undefined) {
    if (!source || typeof source !== "object" || Array.isArray(source) || !Object.keys(source).length
      || Object.keys(source).some(key => !(previous?.hosts ?? hosts).includes(key))) throw new Error("Invalid source hosts");
    for (const host of hosts) if (Object.hasOwn(source, host)) updated[host] = checkSource(source[host]);
    if (!previous) next.base = hash(serialize(updated));
  } else {
    const upstream = sources(io, id, revision, hosts);
    if (!previous) Object.assign(updated, upstream);
    else {
      if (!previous.revision || serialize(Object.keys(upstream)) !== serialize(previous.hosts)) {
        throw new Error("Host changes require manual review");
      }
      const base = sources(io, id, previous.revision, hosts);
      if (hash(serialize(base)) !== previous.base) throw new Error("The pinned upstream source changed");
      for (const host of previous.hosts) {
        const result = gitText({ local: local[host], base: base[host], upstream: upstream[host] },
          ["merge-file", "-p", "--diff3", "local", "base", "upstream"]);
        if (result.conflict) conflicts.push(host);
        updated[host] = checkSource(result.text);
      }
    }
    next.revision = revision;
    next.exclusive = claims(io, id, revision);
    next.base = hash(serialize(upstream));
  }
  next.hosts = Object.keys(updated);
  if (previous && serialize(previous.hosts) !== serialize(next.hosts)) throw new Error("Installed source missing");
  const after = previous ? rows.map(row => row === previous ? next : row) : [...rows, next];
  if (after.length > 256) throw new Error("Too many extensions");
  const owners = new Map();
  for (const row of after) {
    if (!row.enabled) continue;
    for (const name of row.exclusive) {
      if (owners.has(name)) throw new Error(`Disable one of ${row.id} and ${owners.get(name)} before binding ${name}`);
      owners.set(name, row.id);
    }
  }
  const changes = [];
  function change(file, before, value) {
    if (io.read(file) !== before) throw new Error(`Unmanaged or changed source: ${file}`);
    if (before !== value) changes.push({ file, before, value });
  }
  for (const host of next.hosts) {
    change(modulePath(id, host), local[host] ?? null, updated[host]);
    change(`${folders[host]}/installed.ts`, index(idsFor(rows, host)), index(idsFor(after, host)));
  }
  change(manifest, content, serialize(after));
  const review = hash(serialize({ changes, updated }));
  return { review, changes, conflicts, source: updated };
}

export function preview(request, root = repository) {
  const { review, changes, conflicts, source } = prepare(files(root), request);
  const diffs = changes.map(({ file, before, value }) => ({
    file, patch: gitText({ before: before ?? "", after: value },
      ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", "before", "after"]).text,
  }));
  return { review: conflicts.length || !changes.length ? null : review, conflicts, diffs, source };
}

export function apply(request, review, root = repository) {
  const io = files(root);
  const lock = io.path("extensions/.source-lock");
  mkdirSync(lock);
  try {
    const plan = prepare(io, request);
    if (!plan.changes.length || plan.conflicts.length || plan.review !== review) throw new Error("Review a fresh conflict-free preview first");
    const done = [];
    try {
      for (const change of plan.changes) {
        io.replace(change.file, change.before, change.value);
        done.push(change);
      }
    } catch (error) {
      for (const change of done.reverse()) io.replace(change.file, change.value, change.before);
      throw error;
    }
    return { changed: done.map(change => change.file), rebuild: Object.keys(plan.source) };
  } finally {
    rmdirSync(lock);
  }
}

function main([command, id, target, review]) {
  if (command === "points") return points({ host: id === "all" ? undefined : id, query: target, kind: review });
  if (command === "list") return catalog();
  if (command === "read") return inspect({ id, revision: target ? Number(target) : undefined });
  const request = target === "enable" || target === "disable" ? { id, enabled: target === "enable" }
    : target === "source" ? { id, source: JSON.parse(readFileSync(0, "utf8")) } : { id, revision: Number(target) };
  if (command === "apply") return apply(request, review);
  if (command !== "preview") throw new Error("Use points, list, read, preview or apply");
  const plan = preview(request);
  for (const { file, patch } of plan.diffs) process.stdout.write(`${file}\n${patch}\n`);
  if (target === "enable") process.stdout.write(serialize(plan.source));
  return { conflicts: plan.conflicts, review: plan.review };
}

if (import.meta.main) {
  try { process.stdout.write(serialize(main(process.argv.slice(2)))); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
