import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  claudeAppAlternatives,
  openSourceClaudeCheckedAt,
  openSourceClaudeFaq,
  openSourceClaudeMarkdown,
  openWeightModels,
  runSections
} from "./open-source-claude-alternatives.ts";

const docs = fileURLToPath(new URL("../../../../packages/docs/", import.meta.url));
const allSources = [
  ...openWeightModels.flatMap((model) => model.sources),
  ...claudeAppAlternatives.flatMap((app) => app.sources),
  ...runSections.flatMap((section) => section.sources ?? [])
];

test("every model names a licence, an Ollama command, and a public source", () => {
  for (const model of openWeightModels) {
    assert.ok(model.licence, model.family);
    assert.match(model.ollama.command, /^ollama (pull|run) \S+$/, model.family);
    assert.equal(Boolean(model.ollama.cloudOnly), model.ollama.command.endsWith(":cloud"), model.family);
    assert.ok(model.sources.some((source) => source.href.startsWith("https://")), `${model.family} has no public source`);
  }
});

test("every other app links to its own public page, and LM Studio is not called open source", () => {
  for (const app of claudeAppAlternatives) {
    assert.ok(app.sources.length > 0, app.name);
    if (app.name !== "OpenWork") assert.ok(app.sources.every((source) => source.href.startsWith("https://")), app.name);
  }
  assert.equal(claudeAppAlternatives.find((app) => app.name === "LM Studio")?.status, "Not open source");
  assert.equal(claudeAppAlternatives[0].name, "OpenWork");
});

test("internal docs links point at docs pages that exist", () => {
  for (const { href } of allSources.filter((source) => source.href.startsWith("/docs/"))) {
    assert.ok(existsSync(`${docs}${href.slice("/docs/".length)}.mdx`), `${href} has no docs page`);
  }
});

test("the agent markdown carries every source and the checked date", () => {
  assert.match(openSourceClaudeCheckedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(openSourceClaudeMarkdown, /Checked [A-Z][a-z]+ \d{1,2}, \d{4}\./);
  for (const { href } of allSources) {
    const absolute = href.startsWith("http") ? href : `https://openworklabs.com${href}`;
    assert.ok(openSourceClaudeMarkdown.includes(absolute), `${absolute} is missing from the markdown`);
  }
});

test("the page never claims OpenWork is better than another product", () => {
  const copy = JSON.stringify({ openWeightModels, claudeAppAlternatives, runSections, openSourceClaudeFaq }) + openSourceClaudeMarkdown;
  assert.doesNotMatch(copy, /\bbetter than\b|\bthe best\b/i);
});
