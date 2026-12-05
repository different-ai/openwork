import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export function isTextCandidate(file) {
  return /\.(?:md|mdx|mdc)$/i.test(file) || /(?:^|\/)(?:\.cursorrules|\.clinerules)$/.test(file);
}

export function documentKind(file) {
  if (/(?:^|\/)AGENTS\.md$/.test(file)) return "instructions";
  if (/(?:^|\/)(?:skills|agents|commands|\.cursor|\.rules)(?:\/|$)|(?:^|\/)\.cursorrules$/.test(file)) return "skill-or-rule";
  if (/(?:^|\/)(?:specs?|architecture)(?:\/|[.-])|(?:^|\/)[^/]*architecture[^/]*\.(?:md|mdx)$|DESIGN\.md$/.test(file)) return "architecture-or-spec";
  return "documentation";
}

export function textBlocks(content) {
  const blocks = [];
  let fence;
  let frontmatter = false;
  let current;
  function flush() {
    if (current) blocks.push({ ...current, text: current.text.join("\n") });
    current = undefined;
  }
  content.split(/\r?\n/).forEach((line, index) => {
    if (index === 0 && line === "---") { frontmatter = true; return; }
    if (frontmatter) { if (line === "---") frontmatter = false; return; }
    const mark = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = undefined;
      return;
    }
    if (mark) { flush(); fence = mark[1]; return; }
    if (!line.trim() || /^\s*#/.test(line)) { flush(); return; }
    if (/^\s*(?:[-*+] |\d+\. )/.test(line)) flush();
    current ??= { line: index + 1, text: [] };
    current.text.push(line);
  });
  flush();
  return blocks;
}

export function inventory(root) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(isTextCandidate).sort();
  return files.map(file => {
    const data = readFileSync(path.join(root, file));
    const blocks = textBlocks(data.toString("utf8"));
    return {
      path: file, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"),
      kind: documentKind(file),
      reviewStatus: "unreviewed",
      blocks: blocks.map(block => ({ ...block, classification: null, evidence: [], decision: "retain-pending-review" })),
    };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
  console.log(JSON.stringify({ schemaVersion: 1, documents: inventory(root) }, null, 2));
}
