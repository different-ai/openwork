import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function literal(char) {
  return `\\u{${char.codePointAt(0).toString(16)}}`;
}

/** Compile GitHub ref globs, not shell globs. Unexpected operators fail closed. */
export function matchesGithubFilter(pattern, name) {
  const invalid = () => new Error(`Unsupported GitHub filter: ${JSON.stringify(pattern)}`);
  if (typeof pattern !== "string" || !pattern || pattern.startsWith("!")) throw invalid();
  const chars = Array.from(pattern);
  let source = "^";
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char === "*") {
      if (chars[i + 1] !== "*") {
        source += "[^/]*";
      } else if (chars[i + 2] === "*") {
        throw invalid();
      } else if ((i === 0 || chars[i - 1] === "/") && chars[i + 2] === "/") {
        // A complete globstar directory segment can also mean no directories.
        source += "(?:[\\s\\S]*/)?";
        i += 2;
      } else {
        source += "[\\s\\S]*";
        i++;
      }
      continue;
    }

    let atom;
    if (char === "\\") {
      if (++i === chars.length) throw invalid();
      atom = literal(chars[i]);
    } else if (char === "[") {
      let members = "";
      for (i++; i < chars.length && chars[i] !== "]"; i++) {
        const first = chars[i];
        if (first === "\\") {
          if (++i === chars.length) throw invalid();
          members += literal(chars[i]);
        } else if (first === "[" || (!members && "!^".includes(first))) {
          throw invalid();
        } else if (chars[i + 1] === "-" && chars[i + 2] !== "]") {
          const last = chars[i + 2];
          const group = [/[a-z]/, /[A-Z]/, /[0-9]/].find((group) => group.test(first));
          if (!group || !last || !group.test(last) || last < first) throw invalid();
          members += `${literal(first)}-${literal(last)}`;
          i += 2;
        } else if (first === "-" && members && chars[i + 1] !== "]") {
          throw invalid();
        } else {
          members += literal(first);
        }
      }
      if (!members || chars[i] !== "]") throw invalid();
      atom = `[${members}]`;
    } else {
      // Do not interpret brace expansion, extglobs, or regex syntax as literals.
      if ("?+](){}|".includes(char)) throw invalid();
      atom = literal(char);
    }
    source += atom;
    if (chars[i + 1] === "?" || chars[i + 1] === "+") source += chars[++i];
  }
  return new RegExp(`${source}(?![\\s\\S])`, "u").test(name);
}

export function selectedByFilters(patterns, name) {
  let selected = false;
  for (const pattern of patterns) {
    const negative = pattern.startsWith("!");
    if (matchesGithubFilter(negative ? pattern.slice(1) : pattern, name)) selected = !negative;
  }
  return selected;
}

// This is a YAML subset for workflow triggers, not a general YAML loader.
const QUOTED = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")/;
const DASH = /^-(?:[ \t]|$)/;
const BLANK_OR_COMMENT = /^[ \t]*(?:#.*)?$/;
const EMPTY_CONFIG = /^(?:\{\}|null|Null|NULL|~)$/;
const PATH_FILTERS = new Set(["paths", "paths-ignore"]);

const trimStart = (text) => text.replace(/^[ \t]+/, "");
const trim = (text) => trimStart(text).replace(/[ \t]+$/, "");
const uncomment = (text) => trim(text.replace(/(?:^|[ \t]+)#.*$/, ""));
const indent = (line) => line.match(/^ */)[0].length;

function unsupported(text) {
  throw new Error(`Unsupported trigger YAML: ${text}`);
}

function checkCharacters(text) {
  // LF and the trailing CR have already been removed from physical lines.
  // Do not silently discard characters that YAML does not treat as spaces.
  const bad = text.match(/(?![ \t])[\p{Cc}\p{White_Space}\uFEFF]/u)?.[0];
  if (bad) unsupported(`unsupported whitespace or control character U+${bad.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
}

function uncommentSuffix(text) {
  if (text && !/^[ \t]+(?:#.*)?$/.test(text)) unsupported(text);
}

function scalar(text, validate = true) {
  if (text.startsWith("'") || text.startsWith('"')) {
    const token = QUOTED.exec(text)?.[0];
    if (!token) unsupported(text);
    uncommentSuffix(text.slice(token.length));
    const value = token.startsWith("'") ? token.slice(1, -1).replaceAll("''", "'") : JSON.parse(token);
    if (validate) checkCharacters(value);
    return value;
  }
  const plain = uncomment(text);
  if (!plain || /^[!&*|>{}\[\]#%@`]/.test(plain) || /^[?:-](?:[ \t]|$)|:(?:[ \t]|$)/.test(plain)) {
    unsupported(text);
  }
  return plain;
}

function flowSequence(text) {
  const values = [];
  let rest = trimStart(text.slice(1));
  while (!rest.startsWith("]")) {
    const quoted = rest.startsWith("'") || rest.startsWith('"');
    const token = quoted ? QUOTED.exec(rest)?.[0] : /^[^,\[\]{}]+/.exec(rest)?.[0];
    if (!token || (!quoted && uncomment(token) !== trim(token))) unsupported(text);
    values.push(scalar(token));
    rest = trimStart(rest.slice(token.length));
    if (rest.startsWith(",")) rest = trimStart(rest.slice(1));
    else if (!rest.startsWith("]")) unsupported(text);
  }
  uncommentSuffix(rest.slice(1));
  return values;
}

function mappingEntry(text, validate = true) {
  const entry = /^([A-Za-z0-9_.-]+|'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")[ \t]*:(?=[ \t]|$)/.exec(text);
  if (!entry) unsupported(text);
  return [scalar(entry[1], validate), trimStart(text.slice(entry[0].length))];
}

function belongsToValue(line, level) {
  const spaces = indent(line);
  return spaces > level || (spaces === level && DASH.test(line.slice(level)));
}

function blockEntries(lines) {
  const level = indent(lines[0]);
  const entries = new Map();
  for (let i = 0; i < lines.length;) {
    if (indent(lines[i]) !== level) unsupported(lines[i]);
    const [key, raw] = mappingEntry(lines[i++].slice(level));
    if (entries.has(key)) unsupported(`duplicate key ${key}`);
    const start = i;
    while (i < lines.length && belongsToValue(lines[i], level)) i++;
    entries.set(key, { raw, children: lines.slice(start, i) });
  }
  return entries;
}

function sequence(raw, children) {
  if (raw.startsWith("[") && !children.length) return flowSequence(raw);
  if (uncomment(raw) || !children.length) unsupported(raw || "expected a sequence");
  const level = indent(children[0]);
  return children.map((line) => {
    if (indent(line) !== level || !DASH.test(line.slice(level))) unsupported(line);
    return scalar(trimStart(line.slice(level + 1)));
  });
}

function filterList(key, { raw, children }, anchors) {
  // Paths cannot exclude an isolated ref in this model. Allow a shared paths
  // list, but never infer branch or tag filters through an alias.
  const marker = PATH_FILTERS.has(key) && /^([&*])([A-Za-z0-9_-]+)(?=[ \t]|$)/.exec(raw);
  if (!marker) return sequence(raw, children);
  const [, kind, label] = marker;
  const rest = trimStart(raw.slice(marker[0].length));
  if (kind === "*") {
    if (uncomment(rest) || children.length || !anchors.has(label)) unsupported(raw);
    return anchors.get(label)();
  }
  const patterns = sequence(rest, children);
  anchors.set(label, () => patterns);
  return patterns;
}

function rememberPathAnchors(children, anchors) {
  // Unrelated event payloads are opaque. Only inspect a potential shared paths
  // list if a later push filter actually refers to it.
  for (let i = 0; i < children.length; i++) {
    const level = indent(children[i]);
    const match = /^(?:paths(?:-ignore)?|'paths(?:-ignore)?'|"paths(?:-ignore)?"):[ \t]+&([A-Za-z0-9_-]+)(?=[ \t]|$)/
      .exec(children[i].slice(level));
    if (!match) continue;
    let end = i + 1;
    while (end < children.length && belongsToValue(children[end], level)) end++;
    const raw = trimStart(children[i].slice(level + match[0].length));
    const list = children.slice(i + 1, end);
    anchors.set(match[1], () => sequence(raw, list));
  }
}

function parseEvents(raw, children) {
  const events = new Map();
  const anchors = new Map();
  const add = (event, { raw = "", children = [] } = {}) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(event) || events.has(event)) {
      unsupported(`invalid or duplicate event ${JSON.stringify(event)}`);
    }
    const value = uncomment(raw);
    const empty = !children.length && (!value || EMPTY_CONFIG.test(value));
    if (event === "push") {
      if (!empty && value) unsupported(`push: ${raw}`);
      const config = empty ? [] : blockEntries(children);
      const filters = Array.from(config, ([key, node]) => [key, filterList(key, node, anchors)]);
      events.set(event, pushFilters(filters));
    } else if (event === "create" || event === "delete") {
      if (!empty) unsupported(`configuration for ${event}`);
      events.set(event, true);
    } else {
      rememberPathAnchors(children, anchors);
      events.set(event, true);
    }
  };
  if (!uncomment(raw) && children.length && !DASH.test(children[0].slice(indent(children[0])))) {
    if (!indent(children[0])) unsupported(children[0]);
    for (const [event, node] of blockEntries(children)) add(event, node);
  } else {
    const names = raw.startsWith("[") || children.length ? sequence(raw, children) : [scalar(raw)];
    for (const name of names) add(name);
  }
  if (!events.size) unsupported("empty on block");
  return Object.fromEntries(events);
}

function parseWorkflow(source, file) {
  const lines = source.replace(/^\uFEFF/, "").split("\n").map((line) => line.replace(/\r$/, ""));
  let name = file;
  let events;
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (BLANK_OR_COMMENT.test(line)) continue;
    if (indent(line)) unsupported(line);
    const [key, raw] = mappingEntry(line, false);
    const start = i;
    while (i < lines.length && (BLANK_OR_COMMENT.test(lines[i]) || belongsToValue(lines[i], 0))) i++;
    if (key === "on") {
      if (events) unsupported("duplicate on key");
      // Trailing top-level comments can introduce the next property rather
      // than being part of on. Comments nested inside on still get checked.
      let end = i;
      while (end > start && /^(?:#.*)?$/.test(lines[end - 1])) end--;
      for (let j = start - 1; j < end; j++) checkCharacters(lines[j]);
      events = parseEvents(raw, lines.slice(start, end).filter((line) => !BLANK_OR_COMMENT.test(line)));
    } else if (key === "name") {
      // The display name is optional metadata, not part of the guard.
      try { name = scalar(raw, false); } catch { /* Fall back to the file name. */ }
    }
  }
  if (!events) unsupported("missing on key");
  return { file, name, events };
}

const REF_FILTERS = new Map([
  ["branches", "branches"], ["branches-ignore", "branchesIgnore"],
  ["tags", "tags"], ["tags-ignore", "tagsIgnore"],
]);

function stringList(value) {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item);
}

function pushFilters(config) {
  const push = {};
  for (const [key, patterns] of config ?? []) {
    if (!stringList(patterns)) unsupported(`push.${key} must be a non-empty list of strings`);
    if (PATH_FILTERS.has(key)) {
      if (push.paths) unsupported("push cannot combine paths and paths-ignore");
      push.paths = true;
    } else if (REF_FILTERS.has(key)) {
      push[REF_FILTERS.get(key)] = patterns;
      const ignore = key.endsWith("-ignore");
      if (patterns.some((pattern) => pattern.startsWith("!"))) {
        if (ignore || patterns.every((pattern) => pattern.startsWith("!"))) unsupported(`negation in push.${key}`);
      }
      // Validate all ref filters at read time, even when their ref kind is not tested.
      selectedByFilters(patterns, "");
    } else {
      unsupported(`unknown push filter ${key}`);
    }
  }
  if ((push.branches && push.branchesIgnore) || (push.tags && push.tagsIgnore)) {
    unsupported("push cannot combine an include and ignore list for the same ref kind");
  }
  return push;
}

const workflowFile = (file) => /\.ya?ml$/.test(file);

export function parseWorkflowTriggers(files) {
  return files.filter(({ file }) => workflowFile(file)).map(({ file, text }) => {
    try {
      return parseWorkflow(text, file);
    } catch (error) {
      throw new Error(`${file}: the \`on:\` block uses a form the trigger reader does not understand (${error.message}). Either write it in a supported form (see scripts/release/isolated/triggers.mjs) or extend the reader.`, { cause: error });
    }
  });
}

export function readWorkflowTriggers(directory = ".github/workflows") {
  return parseWorkflowTriggers(readdirSync(directory).filter(workflowFile).sort().map((file) => ({
    file, text: readFileSync(join(directory, file), "utf8"),
  })));
}

export function workflowsTriggeredByRefPush({ ref, workflows }) {
  const match = /^refs\/(tags|heads)\/(.+)$/.exec(ref);
  if (!match) throw new Error(`Expected a tag or branch ref: ${ref}`);
  const [, kind, refName] = match;
  const tag = kind === "tags";
  const triggered = [];
  for (const { file, name, events } of workflows) {
    const report = (reason) => triggered.push({ file, name, reason });
    const { push, create, delete: remove } = events;
    if (push) {
      const include = tag ? push.tags : push.branches;
      const ignore = tag ? push.tagsIgnore : push.branchesIgnore;
      const otherKind = tag ? push.branches || push.branchesIgnore : push.tags || push.tagsIgnore;
      // Paths never filter tags; without a change set branches might match them.
      const selected = include ? selectedByFilters(include, refName)
        : ignore ? !selectedByFilters(ignore, refName)
          : !otherKind;
      if (selected) report("push");
    }
    if (create) report("create");
    if (remove) report("delete");
  }
  return triggered;
}
