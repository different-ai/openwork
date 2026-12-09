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
// Unrelated top-level properties (such as jobs) are not parsed.
const QUOTED = /^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")/;

function uncomment(text) {
  return text.replace(/(?:^|[ \t]+)#.*$/, "").trim();
}

function unsupported(text) {
  throw new Error(`Unsupported trigger YAML: ${text}`);
}

function uncommentSuffix(text) {
  if (text && !/^[ \t]+(?:#.*)?$/.test(text)) unsupported(text);
}

function quotedValue(token) {
  return token.startsWith("'") ? token.slice(1, -1).replaceAll("''", "'") : JSON.parse(token);
}

function scalar(text) {
  if (text.startsWith("'") || text.startsWith('"')) {
    const token = QUOTED.exec(text)?.[0];
    if (!token) unsupported(text);
    uncommentSuffix(text.slice(token.length));
    return quotedValue(token);
  }
  const plain = uncomment(text);
  if (!plain || /^[!&*|>{}\[\]#%@`]/.test(plain) || /^[?:-](?:\s|$)|:(?:\s|$)/.test(plain)) {
    unsupported(text);
  }
  return plain;
}

function flowSequence(text) {
  const values = [];
  let rest = text.slice(1).trimStart();
  while (!rest.startsWith("]")) {
    const token = rest.startsWith("'") || rest.startsWith('"')
      ? QUOTED.exec(rest)?.[0]
      : /^[^,\[\]{}]+/.exec(rest)?.[0];
    if (!token) unsupported(text);
    if (!QUOTED.test(token) && uncomment(token) !== token.trim()) unsupported(text);
    values.push(scalar(token));
    rest = rest.slice(token.length).trimStart();
    if (rest.startsWith(",")) rest = rest.slice(1).trimStart();
    else if (!rest.startsWith("]")) unsupported(text);
  }
  uncommentSuffix(rest.slice(1));
  return values;
}

function mappingEntry(text) {
  const key = /^(?:[A-Za-z0-9_.-]+|'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")(?=:(?:\s|$))/.exec(text)?.[0];
  if (!key) unsupported(text);
  return [scalar(key), text.slice(key.length + 1).trimStart()];
}

const PATH_FILTERS = new Set(["paths", "paths-ignore"]);

function parseWorkflow(source, file) {
  // Comments and blank lines have no effect on block indentation.
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/)
    .filter((line) => !/^\s*(?:#.*)?$/.test(line));
  const anchors = new Map();
  let index = 0;
  const indent = () => lines[index]?.match(/^ */)[0].length ?? -1;

  function block(level) {
    const list = /^-(?:\s|$)/.test(lines[index].slice(level));
    const result = list ? [] : new Map();
    while (indent() === level) {
      const text = lines[index++].slice(level);
      if (list) {
        if (!/^-(?:\s|$)/.test(text)) unsupported(text);
        const item = text.slice(1).trimStart();
        // The schedule event uses a sequence of one-entry mappings.
        if (/^[\w.-]+:(?:\s|$)/.test(item)) {
          const [key, raw] = mappingEntry(item);
          result.push(new Map([[key, scalar(raw)]]));
        } else {
          result.push(scalar(item));
        }
      } else {
        const [key, raw] = mappingEntry(text);
        if (result.has(key)) unsupported(`duplicate key ${key}`);
        result.set(key, value(raw, level, key));
      }
      if (indent() > level) unsupported(lines[index]);
    }
    return result;
  }

  function value(raw, level, key) {
    // The one shared workflow filter is a paths list anchored in another event.
    if (PATH_FILTERS.has(key) && /^[&*]/.test(raw)) {
      const marker = /^([&*])([\w-]+)(?:[ \t]|$)/.exec(raw);
      if (!marker) unsupported(raw);
      const [, kind, label] = marker;
      const rest = raw.slice(marker[0].length).trimStart();
      if (kind === "*") {
        if (uncomment(rest) || !anchors.has(label)) unsupported(raw);
        return anchors.get(label);
      }
      if (anchors.has(label) || /^[&*]/.test(rest)) unsupported(raw);
      const paths = value(rest, level, key);
      if (!stringList(paths)) unsupported(raw);
      anchors.set(label, paths);
      return paths;
    }
    if (!raw || raw.startsWith("#")) return indent() > level ? block(indent()) : null;
    if (raw.startsWith("[")) return flowSequence(raw);
    if (/^\{\}(?:$|[ \t])/.test(raw)) {
      uncommentSuffix(raw.slice(2));
      return new Map();
    }
    if (/^(?:null|Null|NULL|~)$/.test(uncomment(raw))) return null;
    return scalar(raw);
  }

  let name = file;
  let triggers;
  while (index < lines.length) {
    if (indent() !== 0) unsupported(lines[index]);
    const [key, raw] = mappingEntry(lines[index++]);
    if (key === "on") {
      if (triggers !== undefined) unsupported("duplicate on key");
      triggers = value(raw, 0, key);
      if (indent() > 0) unsupported(lines[index]);
    } else {
      if (key === "name") name = scalar(raw);
      while (indent() > 0) index++;
    }
  }

  const events = new Map();
  const entries = triggers instanceof Map ? triggers : (Array.isArray(triggers) ? triggers : [triggers])
    .map((event) => [event, null]);
  for (const [event, config] of entries) {
    if (typeof event !== "string" || !/^[a-z][a-z0-9_]*$/.test(event) || events.has(event)) {
      unsupported(`invalid or duplicate event ${String(event)}`);
    }
    if (config !== null && !(config instanceof Map) && !(event === "schedule" && Array.isArray(config))) {
      unsupported(`configuration for ${event}`);
    }
    events.set(event, event === "push" ? pushFilters(config) : true);
  }
  if (!events.size) unsupported("empty on block");
  return { file, name, events: Object.fromEntries(events) };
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

export function readWorkflowTriggers(directory = ".github/workflows") {
  return readdirSync(directory).filter((file) => /\.ya?ml$/.test(file)).sort().map((file) => {
    try {
      return parseWorkflow(readFileSync(join(directory, file), "utf8"), file);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error });
    }
  });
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
