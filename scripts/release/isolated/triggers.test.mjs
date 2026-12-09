import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedTagFor } from "./identity.mjs";
import {
  matchesGithubFilter,
  readWorkflowTriggers,
  selectedByFilters,
  workflowsTriggeredByRefPush,
} from "./triggers.mjs";

const directory = ".github/workflows";
const tag = "isolated/0.18.77-iso.1";
const trigger = (ref) => workflowsTriggeredByRefPush({ ref, workflows: readWorkflowTriggers() });

function workflowFixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "isolated-workflow-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return (file, source) => {
    writeFileSync(join(folder, file), source);
    return readWorkflowTriggers(folder);
  };
}

test("every repository workflow parses, including the shared paths alias", () => {
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/.test(file)).sort();
  assert.ok(files.length > 0);
  const workflows = readWorkflowTriggers();
  assert.deepEqual(workflows.map(({ file }) => file), files);
  const sharedPaths = workflows.find(({ file }) => file === "desktop-document-dependencies.yml");
  assert.deepEqual(sharedPaths?.events.push, { branches: ["dev"], paths: true });
});

test("unsupported on syntax fails closed and names the workflow", (t) => {
  const read = workflowFixture(t);
  for (const source of [
    "on: {push: {tags: ['**']}}\n",
    "on: &shared [push]\n",
    "on:\n  push:\n    branches: *alias\n",
    "on:\n  push:\n    paths: *missing\n",
    "on:\n  push:\n    branches: [dev]\n    unknown-filter: [dev]\n",
    "on:\n  push:\n    tags: ['{dev,main}']\n",
    "on:\n  push:\n    tags: [v1]\n  push:\n    tags: ['**']\n",
    'on: workflow_dispatch\n"on": [push]\n',
    "on:\n  - push\n  create:\n",
    "on:\n  push:\n    tags: []\n",
  ]) {
    assert.throws(() => read("unsupported.yaml", source), /^Error: unsupported\.yaml:/, source);
  }
});

test("quoted keys, scalar and sequence events, comments, and path filters parse", (t) => {
  const read = workflowFixture(t);
  assert.deepEqual(read("fixture.yml", "'on': 'push' # allow all refs\n")[0].events, { push: {} });
  assert.deepEqual(read("fixture.yml", "on: [push, 'create', delete, release] # comment\n")[0].events,
    { push: {}, create: true, delete: true, release: true });
  assert.deepEqual(read("fixture.yml", "on:\n  - push\n  - create # comment\n")[0].events,
    { push: {}, create: true });
  assert.deepEqual(read("fixture.yml", [
    'name: "Name: example #1" # comment',
    '"on":',
    '  push:',
    '    "branches-ignore": [dev, "test,#not-a-comment"]',
    '    tags-ignore:',
    "      - 'archive/**' # comment",
    '    paths-ignore: [ignored/**]',
  ].join("\n"))[0], {
    file: "fixture.yml",
    name: "Name: example #1",
    events: { push: { branchesIgnore: ["dev", "test,#not-a-comment"], tagsIgnore: ["archive/**"], paths: true } },
  });
});

test("the isolated release ref triggers no workflows as a tag or branch", () => {
  assert.equal(isolatedTagFor("0.18.77-iso.1"), tag);
  assert.deepEqual(trigger(`refs/tags/${tag}`), []);
  assert.deepEqual(trigger(`refs/heads/${tag}`), []);
});

test("a stable tag triggers exactly the workflows with a v* tag filter", () => {
  const stable = readWorkflowTriggers().filter(({ events }) => events.push?.tags?.includes("v*"))
    .map(({ file }) => file);
  for (const file of ["release-macos-aarch64.yml", "publish-ee-images.yml", "expedited-release-audit.yml"]) {
    assert.ok(stable.includes(file), `${file} should retain its v* filter`);
  }
  assert.deepEqual(trigger("refs/tags/v0.18.77").map(({ file, reason }) => [file, reason]),
    stable.map((file) => [file, "push"]));
});

test("a v-prefixed isolated version triggers the enterprise publisher", () => {
  assert.ok(trigger("refs/tags/v0.18.77-iso.1").some(({ file, reason }) =>
    file === "publish-ee-images.yml" && reason === "push"));
});

test("no repository workflow selects all refs or listens for ref creation", () => {
  const unsafe = readWorkflowTriggers().filter(({ events: { push, create } }) =>
    create || (push && !push.branches && !push.branchesIgnore && !push.tags && !push.tagsIgnore));
  assert.deepEqual(unsafe.map(({ file }) => file), []);
});

test("each individual tag filter excludes the isolated namespace", () => {
  for (const { file, events: { push } } of readWorkflowTriggers()) {
    for (const pattern of [...(push?.tags ?? []), ...(push?.tagsIgnore ?? [])]) {
      const glob = pattern.startsWith("!") ? pattern.slice(1) : pattern;
      for (const version of ["0.18.77-iso.1", "0.19.0-iso.12", "10.101.102-iso.3"]) {
        assert.equal(matchesGithubFilter(glob, isolatedTagFor(version)), false, `${file}: ${pattern} / ${version}`);
      }
    }
  }
});

test("GitHub filter globs support ref separators, repetitions, classes, and escapes", () => {
  for (const [pattern, name, selected] of [
    ["*", "feature", true],
    ["*", "feature/foo", false],
    ["feature/*", "feature/foo/bar", false],
    ["feature/**", "feature/foo/bar", true],
    ["**/dev", "dev", true],
    ["**/dev", "org/team/dev", true],
    ["dev**next", "dev/a/next", true],
    ["v[12].[0-9]+.[0-9]+", "v2.11.0", true],
    ["v[12].[0-9]+.[0-9]+", "v3.11.0", false],
    ["v[12].[0-9]+.[0-9]+", "v2.a.0", false],
    ["v[12].[0-9]+.[0-9]+", "v2..0", false],
    ["ref[._-]name", "ref-name", true],
    ["v1?", "v", true],
    ["v1?", "v1", true],
    ["v1?", "v11", false],
    ["v.+", "v...", true],
    ["v.+", "v123", false],
    [String.raw`v\+\*`, "v+*", true],
    [String.raw`\!topic`, "!topic", true],
    ["dev", "dev\n", false],
  ]) {
    assert.equal(matchesGithubFilter(pattern, name), selected, `${pattern} against ${JSON.stringify(name)}`);
  }
});

test("ordered filters accept later includes and exclusions, with no implicit match", () => {
  const filters = ["releases/**", "!releases/**-alpha", "releases/special-alpha"];
  assert.equal(selectedByFilters(filters, "releases/1-alpha"), false);
  assert.equal(selectedByFilters(filters, "releases/special-alpha"), true);
  assert.equal(selectedByFilters([...filters, "!releases/special-alpha"], "releases/special-alpha"), false);
  assert.equal(selectedByFilters(filters, "releases/1"), true);
  assert.equal(selectedByFilters(filters, "dev"), false);
  assert.equal(selectedByFilters([], "dev"), false);
});

test("unsupported filter syntax throws, even after a pattern already matches", () => {
  for (const pattern of ["", "[", "[]", "[!a]", "[a-Z]", "[[:digit:]]", "foo\\", "foo***", "?dev",
    "foo{a,b}", "@(foo|bar)", "(foo|bar)", "*?"]) {
    assert.throws(() => matchesGithubFilter(pattern, "foo"), /Unsupported GitHub filter/);
  }
  assert.throws(() => selectedByFilters(["**", "!foo{a,b}"], "dev"), /Unsupported GitHub filter/);
});

test("ref push detection models each ref kind, conservatively includes paths and ref lifecycle events", () => {
  const configs = {
    all: { push: {} },
    pathsOnly: { push: { paths: true } },
    tagsOnly: { push: { tags: ["v*"], paths: true } },
    headsOnly: { push: { branches: ["v*"], paths: true } },
    ignoredTags: { push: { tagsIgnore: ["v*"] } },
    ignoredHeads: { push: { branchesIgnore: ["v*"] } },
    mixed: { push: { tags: ["v*"], branchesIgnore: ["dev"] } },
    lifecycle: { create: true, delete: true, release: true },
  };
  const workflows = Object.entries(configs).map(([name, events]) => ({ file: `${name}.yml`, name, events }));
  const find = (ref) => workflowsTriggeredByRefPush({ ref, workflows }).map(({ name, reason }) => `${name}:${reason}`);
  const always = ["all:push", "pathsOnly:push"];
  const lifecycle = ["lifecycle:create", "lifecycle:delete"];
  assert.deepEqual(find("refs/tags/v1"), [...always, "tagsOnly:push", "mixed:push", ...lifecycle]);
  assert.deepEqual(find("refs/tags/other"), [...always, "ignoredTags:push", ...lifecycle]);
  assert.deepEqual(find("refs/heads/v1"), [...always, "headsOnly:push", "mixed:push", ...lifecycle]);
  assert.deepEqual(find("refs/heads/dev"), [...always, "ignoredHeads:push", ...lifecycle]);
  assert.throws(() => find("refs/pull/21/merge"), /Expected a tag or branch ref/);
});
