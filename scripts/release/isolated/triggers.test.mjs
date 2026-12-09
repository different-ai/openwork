import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedTagFor } from "./identity.mjs";
import {
  matchesGithubFilter,
  parseWorkflowTriggers,
  readWorkflowTriggers,
  selectedByFilters,
  workflowsTriggeredByRefPush,
} from "./triggers.mjs";

const directory = ".github/workflows";
const versions = ["0.18.77-iso.1", "0.19.0-iso.12", "10.101.102-iso.3"];
const fixtureFile = (stem, extension = "yml") => `${stem}.${extension}`;
const parse = (text, file = fixtureFile("fixture")) => parseWorkflowTriggers([{ file, text }])[0];
const guidance = "Isolated releases use refs named isolated/<version>; narrow this workflow's filter so it does not match them.";

function assertIsolatedGuard(workflows) {
  for (const { file, events: { push, create, delete: remove } } of workflows) {
    assert.ok(!create && !remove,
      `${file} listens for create or delete events. Remove those triggers or replace them with a push trigger scoped to non-isolated refs.`);
    assert.ok(!push || push.branches || push.branchesIgnore || push.tags || push.tagsIgnore,
      `${file} has a push without ref filters. Add a branch or tag filter that excludes isolated/<version>.`);
  }
  for (const version of versions) {
    const name = `isolated/${version}`;
    assert.equal(isolatedTagFor(version), name, "Keep isolated release tags in the reserved isolated/<version> namespace.");
    for (const kind of ["tags", "heads"]) {
      const ref = `refs/${kind}/${name}`;
      for (const { file, reason } of workflowsTriggeredByRefPush({ ref, workflows })) {
        assert.fail(`${file} would run on ${reason} when ${ref} is pushed. ${guidance}`);
      }
    }
    for (const { file, events: { push } } of workflows) {
      for (const key of ["tags", "tagsIgnore", "branches", "branchesIgnore"]) {
        for (const pattern of push?.[key] ?? []) {
          const glob = pattern.startsWith("!") ? pattern.slice(1) : pattern;
          assert.equal(matchesGithubFilter(glob, name), false,
            `${file}: ${key} pattern ${JSON.stringify(pattern)} matches ${name}. ${guidance}`);
        }
      }
    }
  }
}

test("every repository workflow parses and excludes isolated release tags and branches", () => {
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/.test(file)).sort();
  assert.ok(files.length > 0, `Run the guard from the repository root with ${directory} present.`);
  const workflows = readWorkflowTriggers();
  assert.deepEqual(workflows.map(({ file }) => file), files, "The reader must include every .yml and .yaml workflow.");
  assertIsolatedGuard(workflows);
});

test("stable and v-prefixed isolated tags are positive controls", () => {
  const workflows = readWorkflowTriggers();
  for (const ref of ["refs/tags/v0.18.77", "refs/tags/v0.18.77-iso.1"]) {
    assert.ok(workflowsTriggeredByRefPush({ ref, workflows }).some(({ reason }) => reason === "push"),
      `The reader must detect at least one workflow for ${ref}. If the release tag convention changed, update this positive control.`);
  }
});

test("harmless notification and unrelated tag workflows leave the isolation guard green", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "isolated-workflow-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const notification = fixtureFile("notification");
  writeFileSync(join(folder, notification), "on:\n  push:\n    tags: [v0.18.*]\n");
  writeFileSync(join(folder, fixtureFile("unrelated", "yaml")), "on:\n  push:\n    tags: [docs/v*]\n");
  const workflows = readWorkflowTriggers(folder);
  assertIsolatedGuard(workflows);
  assert.ok(workflowsTriggeredByRefPush({ ref: "refs/tags/v0.18.77", workflows })
    .some(({ file }) => file === notification), "The notification fixture must actually run for the stable tag.");
});

test("the in-memory reader accepts file paths and both extensions, and skips other entries", () => {
  const first = join("snapshot", fixtureFile("first"));
  const second = fixtureFile("second", "yaml");
  assert.deepEqual(parseWorkflowTriggers([]), []);
  assert.deepEqual(parseWorkflowTriggers([
    { file: first, text: "on: push" },
    { file: fixtureFile("ignore", "txt"), text: "not YAML" },
    { file: second, text: "on: pull_request" },
  ]), [
    { file: first, name: first, events: { push: {} } },
    { file: second, name: second, events: { pull_request: true } },
  ]);
});

test("unsupported on syntax fails closed and names the workflow", () => {
  const file = join("snapshot", fixtureFile("unsupported", "yaml"));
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
    "on:\n  delete:\n    tags: [v1]\n",
  ]) {
    assert.throws(() => parse(source, file), (error) => error.message.startsWith(`${file}:`) &&
      error.message.includes("or extend the reader"), source);
  }
});

test("non-ASCII whitespace and controls in on fail closed rather than changing filters", () => {
  const file = fixtureFile("characters");
  for (const [body, code] of [
    ["    tags-ignore:\n    - isolated/**\u00A0", "00A0"],
    ["    tags-ignore:\n      - \u00A0isolated/**", "00A0"],
    ["    tags-ignore: [isolated/**\u2003]", "2003"],
    ['    tags-ignore: ["isolated/**\\u00A0"]', "00A0"],
    ["    tags-ignore: [v1]\n    \u0085", "0085"],
    ["    tags-ignore: [v1\u0000]", "0000"],
    ["    tags-ignore: [v1\r]", "000D"],
    ["    tags-ignore: [v1] # \u2028", "2028"],
  ]) {
    assert.throws(() => parse(`on:\n  push:\n${body}\n`, file), (error) => error.message.startsWith(`${file}:`) &&
      error.message.includes(`U+${code}`), `Reject U+${code} inside on instead of dropping it.`);
  }
});

test("quoted keys, scalar and sequence events, and lifecycle events parse", () => {
  assert.deepEqual(parse("'on': 'push' # allow all refs\n").events, { push: {} });
  assert.deepEqual(parse("on: [push, pull_request] # comment\n").events, { push: {}, pull_request: true });
  for (const indent of ["", "  "]) {
    assert.deepEqual(parse(`on:\n${indent}- push\n${indent}- create # comment\n${indent}- delete\n`).events,
      { push: {}, create: true, delete: true });
  }
  assert.deepEqual(parse("on:\n  create: {} # comment\n  delete: null\n").events, { create: true, delete: true });
});

test("CRLF, ignore filters, inline comments, ASCII separators and indentless filter lists parse", () => {
  const file = fixtureFile("ignore-filters");
  assert.deepEqual(parse([
    'name: "Name: example #1" # comment',
    '"on":',
    '  push:',
    '    "branches-ignore":\t[dev, "test,#not-a-comment"] # comment',
    '    tags-ignore: # use an indentless list',
    "    - 'archive/**' # comment",
    '    paths-ignore: [ignored/**]',
    'jobs: # This is outside on.',
    '  job: # \u00A0 is outside on too.',
  ].join("\r\n"), file), {
    file,
    name: "Name: example #1",
    events: { push: { branchesIgnore: ["dev", "test,#not-a-comment"], tagsIgnore: ["archive/**"], paths: true } },
  });
});

test("unrelated event payloads are opaque, except for shared path lists referenced by push", () => {
  const { events } = parse([
    "on:",
    "  pull_request:",
    "    paths: &shared",
    "    - src/**",
    "  workflow_dispatch:",
    "    inputs:",
    "      arbitrary:",
    "        description: >-",
    "          A folded string with a colon: and a hash #",
    "        options: [{key: [value]}, *unknown]",
    "  schedule:",
    "  - cron: '23 8 * * *'",
    "    timezone: Etc/UTC",
    "  workflow_call: {inputs: {example: {type: string}}}",
    "  workflow_run:",
    "    workflows: [Upstream]",
    "  release: {types: [published]}",
    "  issue_comment: {types: [created]}",
    "  future_event:",
    "    custom: !custom_type {nested: [one, two]}",
    "  push:",
    "    tags: ['v*', '!v0.0.*'] # negation is ordered",
    "    paths: *shared",
    "",
  ].join("\n"));
  assert.deepEqual(events, {
    pull_request: true, workflow_dispatch: true, schedule: true, workflow_call: true,
    workflow_run: true, release: true, issue_comment: true, future_event: true,
    push: { tags: ["v*", "!v0.0.*"], paths: true },
  });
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
