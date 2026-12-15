import { homedir } from "node:os";
import { COMMAND_WRAPPERS, SHELL_INTERPRETERS, looseFillOnlyProgramIn } from "./agent-permission-engine.js";

type Word = { text: string; raw: string; quoted: boolean; expands: boolean; glob: boolean };
type Token = { kind: "word"; word: Word } | { kind: "op"; op: string } | { kind: "redirect" };
type Heredoc = { body: string; literal: boolean };
type Tokens = { tokens: Token[]; substitutions: string[]; heredocs: Heredoc[]; complete: boolean };

const KEYWORDS = new Set(["!", "{", "}", "if", "then", "elif", "else", "fi", "while", "until", "do", "done", "coproc"]);
const HEADERS = new Set(["for", "select", "function"]);
const PAYLOAD_COMMANDS = new Set(["eval", "trap", "watch"]);
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const SCAN_DEPTH = 8;
const SCAN_BUDGET = 20_000;

function balanced(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") index++;
    else if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) return -1;
      index = end;
    } else if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) return -1;
      index = end;
    } else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index;
  }
  return -1;
}

function tokenize(text: string): Tokens {
  const tokens: Token[] = [];
  const substitutions: string[] = [];
  const heredocs: Heredoc[] = [];
  const pending: Array<{ delimiter: string; literal: boolean; strip: boolean }> = [];
  let complete = true;
  const open: { word: Word | null; start: number } = { word: null, start: 0 };
  const begin = (at: number): Word => {
    if (open.word) return open.word;
    const started = { text: "", raw: "", quoted: false, expands: false, glob: false };
    open.word = started;
    open.start = at;
    return started;
  };
  const flush = (end: number) => {
    const word = open.word;
    if (!word) return;
    word.raw = text.slice(open.start, end);
    tokens.push({ kind: "word", word });
    open.word = null;
  };
  const substitution = (from: number): number => {
    const close = balanced(text, from);
    if (close === -1) { complete = false; return text.length; }
    substitutions.push(text.slice(from + 1, close));
    return close + 1;
  };
  const backtick = (from: number): number => {
    let close = from + 1;
    while (close < text.length && text[close] !== "`") close += text[close] === "\\" ? 2 : 1;
    if (close >= text.length) { complete = false; return text.length; }
    substitutions.push(text.slice(from + 1, close).replace(/\\([`$\\])/g, "$1"));
    return close + 1;
  };
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    const next = text[index + 1];
    if (char === "\\" && next === "\n") { index += 2; continue; }
    if (char === " " || char === "\t" || char === "\r") { flush(index); index++; continue; }
    if (char === "\n") {
      flush(index);
      tokens.push({ kind: "op", op: "\n" });
      index++;
      for (const here of pending.splice(0)) {
        const lines: string[] = [];
        let closed = false;
        while (index < text.length) {
          const end = text.indexOf("\n", index);
          const line = text.slice(index, end === -1 ? text.length : end);
          index = end === -1 ? text.length : end + 1;
          if ((here.strip ? line.replace(/^\t+/, "") : line) === here.delimiter) { closed = true; break; }
          lines.push(line);
        }
        if (!closed) complete = false;
        heredocs.push({ body: lines.join("\n"), literal: here.literal });
      }
      continue;
    }
    if (char === "#" && !open.word) {
      const end = text.indexOf("\n", index);
      index = end === -1 ? text.length : end;
      continue;
    }
    if ((char === "<" || char === ">") && next === "(") {
      begin(index).expands = true;
      index = substitution(index + 1);
      continue;
    }
    if (char === "&" && next === ">") {
      flush(index);
      tokens.push({ kind: "redirect" });
      index += text[index + 2] === ">" ? 3 : 2;
      continue;
    }
    if (char === ";" || char === "&" || char === "|" || char === "(" || char === ")") {
      flush(index);
      const two = text.slice(index, index + 2);
      const op = two === "&&" || two === "||" || two === ";;" || two === "|&" ? two : char;
      tokens.push({ kind: "op", op });
      index += op.length;
      continue;
    }
    if (char === "<" || char === ">") {
      const descriptor = open.word;
      if (descriptor && /^\d+$/.test(descriptor.text) && !descriptor.quoted) open.word = null;
      else flush(index);
      if (text.startsWith("<<<", index)) { tokens.push({ kind: "redirect" }); index += 3; continue; }
      if (text.startsWith("<<", index)) {
        const strip = text[index + 2] === "-";
        index += strip ? 3 : 2;
        while (text[index] === " " || text[index] === "\t") index++;
        let delimiter = "";
        let literal = false;
        while (index < text.length && !/[\s;&|()<>]/.test(text.charAt(index))) {
          const at = text.charAt(index);
          if (at === "'" || at === '"') {
            const end = text.indexOf(at, index + 1);
            if (end === -1) { complete = false; index = text.length; break; }
            delimiter += text.slice(index + 1, end);
            literal = true;
            index = end + 1;
          } else if (at === "\\" && index + 1 < text.length) {
            delimiter += text[index + 1];
            literal = true;
            index += 2;
          } else { delimiter += at; index++; }
        }
        if (delimiter) pending.push({ delimiter, literal, strip });
        else complete = false;
        continue;
      }
      tokens.push({ kind: "redirect" });
      const two = text.slice(index, index + 2);
      index += two === ">>" || two === ">&" || two === "<&" || two === ">|" || two === "<>" ? 2 : 1;
      continue;
    }
    if (char === "'" || (char === "$" && next === "'")) {
      const current = begin(index);
      const quote = char === "$" ? index + 1 : index;
      let end = quote + 1;
      if (char === "$") while (end < text.length && text[end] !== "'") end += text[end] === "\\" ? 2 : 1;
      else end = text.indexOf("'", quote + 1);
      if (end === -1 || end >= text.length) { complete = false; index = text.length; continue; }
      current.text += text.slice(quote + 1, end);
      current.quoted = true;
      index = end + 1;
      continue;
    }
    if (char === '"' || (char === "$" && next === '"')) {
      const current = begin(index);
      current.quoted = true;
      index += char === "$" ? 2 : 1;
      let closed = false;
      while (index < text.length) {
        const at = text.charAt(index);
        if (at === '"') { closed = true; index++; break; }
        if (at === "\\" && index + 1 < text.length) {
          const escaped = text.charAt(index + 1);
          if (escaped !== "\n") current.text += /[$`"\\]/.test(escaped) ? escaped : `\\${escaped}`;
          index += 2;
        } else if (at === "`") {
          current.expands = true;
          index = backtick(index);
        } else if (at === "$" && text[index + 1] === "(") {
          current.expands = true;
          index = substitution(index + 1);
        } else {
          if (at === "$" && /[A-Za-z_{@*#?!0-9$-]/.test(text[index + 1] ?? "")) current.expands = true;
          current.text += at;
          index++;
        }
      }
      if (!closed) complete = false;
      continue;
    }
    if (char === "\\") {
      begin(index).text += next ?? "";
      index += 2;
      continue;
    }
    if (char === "`") {
      begin(index).expands = true;
      index = backtick(index);
      continue;
    }
    if (char === "$" && next === "(") {
      begin(index).expands = true;
      index = substitution(index + 1);
      continue;
    }
    const current = begin(index);
    if (char === "$" && /[A-Za-z_{@*#?!0-9$-]/.test(next ?? "")) current.expands = true;
    if (char === "*" || char === "?" || char === "[") current.glob = true;
    current.text += char;
    index++;
  }
  flush(text.length);
  for (const here of pending) {
    complete = false;
    heredocs.push({ body: "", literal: here.literal });
  }
  return { tokens, substitutions, heredocs, complete };
}

function simpleCommands(tokens: readonly Token[]): Word[][] {
  const commands: Word[][] = [];
  let words: Word[] = [];
  let skip = false;
  let parens = 0;
  let cases = 0;
  let pattern = false;
  const end = (op: string) => {
    let from = 0;
    let header = false;
    for (const word of words) {
      if (word.quoted || word.expands) break;
      if (word.text === "case") { cases++; pattern = true; header = true; break; }
      if (word.text === "esac") { cases = Math.max(0, cases - 1); pattern = false; from++; continue; }
      if (HEADERS.has(word.text)) { header = true; break; }
      if (KEYWORDS.has(word.text)) { from++; continue; }
      break;
    }
    const wasPattern = pattern && !header;
    if (op === "(") parens++;
    if (op === ")") {
      if (parens > 0) parens--;
      else if (cases > 0) pattern = false;
    }
    if (op === ";;" && cases > 0) pattern = true;
    if (!header && !wasPattern) {
      const assignments = words.slice(from).findIndex((word) => word.quoted || !/^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/.test(word.raw));
      if (assignments !== -1) commands.push(words.slice(from + assignments));
    }
    words = [];
  };
  for (const token of tokens) {
    if (token.kind === "redirect") { skip = true; continue; }
    if (token.kind === "op") { skip = false; end(token.op); continue; }
    if (skip) { skip = false; continue; }
    words.push(token.word);
  }
  end("");
  return commands;
}

function programName(word: string): string {
  return (word.split(/[\\/]/).pop() ?? "").replace(/\.(?:exe|cmd|bat|com)$/i, "");
}

function computed(word: Word): boolean {
  if (word.expands) return true;
  if (word.text === "[" || word.text === "[[" || word.text === "{}") return false;
  return word.glob || (!word.quoted && /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(word.text));
}

type Reading = { invocations: Word[][]; exact: boolean };

function read(line: string): Reading {
  const invocations: Word[][] = [];
  let exact = true;
  let budget = SCAN_BUDGET;
  const seen = new Set<string>();
  const scan = (text: string, depth: number) => {
    if (!text.trim() || seen.has(text)) return;
    seen.add(text);
    if (depth > SCAN_DEPTH) { exact = false; return; }
    const { tokens, substitutions, heredocs, complete } = tokenize(text);
    if (!complete) exact = false;
    const commands = simpleCommands(tokens);
    let shell = false;
    const considered = new Set<Word>();
    const wrapped = (words: readonly Word[], from: number) => {
      let optional = false;
      for (const [at, word] of words.entries()) {
        if (at < from) continue;
        if (!word.quoted && word.text.startsWith("-")) { optional = true; continue; }
        if (!word.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word.raw)) { optional = false; continue; }
        consider(words.slice(at));
        if (word.quoted && /\s/.test(word.text)) scan(word.text, depth + 1);
        if (optional || /^\d+(?:\.\d+)?[smhd]?$/.test(word.text) || word.text === "{}") { optional = false; continue; }
        break;
      }
    };
    const consider = (words: readonly Word[]) => {
      const program = words[0];
      if (!program || considered.has(program)) return;
      considered.add(program);
      if (--budget < 0) { exact = false; return; }
      if (computed(program)) exact = false;
      invocations.push([...words]);
      const name = programName(program.text);
      if (name === "time" || COMMAND_WRAPPERS.has(name)) wrapped(words, 1);
      for (const [at, word] of words.entries()) {
        if (at === 0 || /\s/.test(word.text)) continue;
        if (FIND_ACTIONS.has(word.text) || COMMAND_WRAPPERS.has(programName(word.text))) wrapped(words, at + 1);
      }
      const interpreter = SHELL_INTERPRETERS.has(name);
      if (!interpreter && !PAYLOAD_COMMANDS.has(name)) return;
      if (interpreter) shell = true;
      const rest = words.slice(1);
      if (rest.some((word) => word.expands)) exact = false;
      if (name === "eval") scan(rest.map((word) => word.text).join(" "), depth + 1);
      for (const [at, word] of rest.entries()) {
        if (/\s/.test(word.text)) scan(word.text, depth + 1);
        else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word.text) || word.text === "--command") scan(rest[at + 1]?.text ?? "", depth + 1);
        else if (word.text.startsWith("--command=")) scan(word.text.slice("--command=".length), depth + 1);
      }
    };
    for (const words of commands) consider(words);
    for (const inner of substitutions) scan(inner, depth + 1);
    for (const here of heredocs) {
      if (here.literal) continue;
      const inner = tokenize(here.body);
      for (const body of inner.substitutions) scan(body, depth + 1);
    }
    if (!shell) return;
    for (const words of commands) {
      for (const [at, word] of words.entries()) {
        if (word.quoted && /\s/.test(word.text)) scan(word.text, depth + 1);
        else consider(words.slice(at));
      }
    }
    for (const here of heredocs) scan(here.body, depth + 1);
  };
  scan(line, 0);
  return { invocations, exact };
}

function names(word: Word): string[] {
  const unquoted = word.raw.replace(/^["']|["']$/g, "");
  return [...new Set([programName(word.text), programName(unquoted)])];
}

function sameArgument(wanted: string, given: Word | undefined): boolean {
  if (!given) return false;
  if (given.text === wanted) return true;
  const home = homedir();
  const expanded = given.raw.startsWith("~/") && !given.quoted ? `${home}${given.text.slice(1)}`
    : given.text.replace(/^\$(?:HOME|\{HOME\})(?=\/)/, home);
  return expanded === wanted;
}

function escapedPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function showFillOnlyCommand(command: readonly string[]): string {
  return command.join(" ");
}

const GITHUB_PR_OPERATIONS = new Set(["view", "list", "status", "checks", "diff", "create", "merge", "edit", "comment", "review", "ready", "close", "reopen"]);

function usesGitHubSignIn(words: readonly Word[]): boolean {
  const [, group, operation] = words;
  if (!group || computed(group)) return false;
  if (group.text === "--version" && words.length === 2) return true;
  return group.text === "pr" && !!operation && !computed(operation) && GITHUB_PR_OPERATIONS.has(operation.text);
}

export function fillOnlyProgramIn(commandLine: string, programs: readonly string[], commands: readonly (readonly string[])[] = []): string | null {
  if (programs.length === 0 && commands.length === 0) return null;
  const { invocations, exact } = read(commandLine);
  for (const words of invocations) {
    const [running] = words;
    if (!running) continue;
    const called = names(running);
    const program = programs.find((name) => called.includes(name));
    if (program !== undefined && !(exact && program === "gh" && usesGitHubSignIn(words))) return program;
    const command = commands.find(([named, ...wanted]) => named !== undefined && called.includes(programName(named))
      && (wanted.length === 0 ? words.length === 1 : wanted.every((argument, at) => sameArgument(argument, words[at + 1]))));
    if (command !== undefined) return showFillOnlyCommand(command);
  }
  if (exact) return null;
  const loose = looseFillOnlyProgramIn(commandLine, programs);
  if (loose !== null) return loose;
  const word = (name: string) => new RegExp(`(^|[^\\w.-])${escapedPattern(name)}([^\\w.-]|$)`).test(commandLine);
  const repeated = commands.find(([named, ...wanted]) => named !== undefined && word(programName(named)) && wanted.every((argument) => commandLine.includes(argument)));
  return repeated === undefined ? null : showFillOnlyCommand(repeated);
}
