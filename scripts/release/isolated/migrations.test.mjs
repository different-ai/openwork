import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isCanonicalStableVersion } from "./identity.mjs";
import {
  JOURNAL_PATH,
  compareMigrationJournals,
  parseJournal,
  preflightReturnToStable,
  readJournalAtRevision,
} from "./migrations.mjs";

const root = new URL("../../..", import.meta.url);
const first = { idx: 1, tag: "0001_first", when: 1000 };
const second = { idx: 2, tag: "0002_second", when: 2000 };
const third = { idx: 3, tag: "0003_third", when: 3000 };

function journalText(entries) {
  return JSON.stringify({ version: "7", dialect: "mysql", entries });
}

function compare(isolated, stable) {
  return compareMigrationJournals({
    isolated: parseJournal(journalText(isolated)),
    stable: parseJournal(journalText(stable)),
  });
}

function readRepositoryJournal() {
  return parseJournal(readFileSync(new URL(JOURNAL_PATH, root), "utf8"));
}

void test("identical journals have no differences", () => {
  assert.deepEqual(compare([first, second], [first, second]), {
    ok: true, state: "identical", problems: [], isolatedOnly: [], stableOnly: [], divergesAt: null,
  });
});

void test("stable may adopt an exact prefix of its history", () => {
  assert.deepEqual(compare([first], [first, second, third]), {
    ok: true, state: "stable-ahead", problems: [], isolatedOnly: [], stableOnly: [second.tag, third.tag], divergesAt: null,
  });
});

void test("an empty isolated journal is a prefix of stable", () => {
  assert.deepEqual(compare([], [first]), {
    ok: true, state: "stable-ahead", problems: [], isolatedOnly: [], stableOnly: [first.tag], divergesAt: null,
  });
});

void test("isolated migrations not yet in stable block the return", () => {
  const { problems, ...result } = compare([first, second, third], [first]);
  assert.deepEqual(result, {
    ok: false, state: "isolated-ahead", isolatedOnly: [second.tag, third.tag], stableOnly: [], divergesAt: null,
  });
  assert.match(problems.join(" "), /fix must land on the stable line first.*later stable release/);
});

void test("different tags at the same idx diverge at the first mismatch", () => {
  const alternate = { ...second, tag: "0002_alternate" };
  const { problems, ...result } = compare([first, alternate, third], [first, second, third]);
  assert.deepEqual(result, {
    ok: false, state: "divergent", isolatedOnly: [alternate.tag, third.tag], stableOnly: [second.tag, third.tag], divergesAt: 2,
  });
  assert.match(problems.join(" "), /idx 2.*0002_alternate.*0002_second/);
});

void test("different timestamps for the same tag diverge", () => {
  const { problems, ...result } = compare([first, { ...second, when: 2500 }], [first, second]);
  assert.deepEqual(result, {
    ok: false, state: "divergent", isolatedOnly: [second.tag], stableOnly: [second.tag], divergesAt: 2,
  });
  assert.match(problems.join(" "), /2500.*2000/);
});

void test("an extra stable migration in the middle is divergent, not stable-ahead", () => {
  const inserted = { idx: 2, tag: "inserted", when: 1500 };
  const result = compare([first, second, third], [first, inserted, { ...second, idx: 3 }, { ...third, idx: 4 }]);
  assert.equal(result.state, "divergent");
  assert.equal(result.ok, false);
  assert.equal(result.divergesAt, 2);
});

void test("the same tags in a different order are divergent", () => {
  const result = compare([first, second, third], [first, { ...second, tag: third.tag }, { ...third, tag: second.tag }]);
  assert.equal(result.state, "divergent");
  assert.equal(result.ok, false);
  assert.equal(result.divergesAt, 2);
});

void test("parseJournal picks only the migration identity fields", () => {
  const entry = { ...first, version: "5", breakpoints: true };
  assert.deepEqual(parseJournal(journalText([entry])), [first]);
});

void test("parseJournal rejects invalid JSON and malformed entries", () => {
  assert.throws(() => parseJournal("{"), SyntaxError);
  for (const text of ["null", "[]", '{"entries":{}}']) {
    assert.throws(() => parseJournal(text), /entries array/);
  }
  assert.throws(() => parseJournal(journalText([null])), /idx 1/);
  assert.throws(() => parseJournal(journalText([{ ...first, tag: "" }])), /expected a tag/);
  assert.throws(() => parseJournal(journalText([{ ...first, when: "1000" }])), /integer timestamp/);
  assert.throws(() => parseJournal(journalText([{ ...first, when: 1000.5 }])), /integer timestamp/);
});

void test("parseJournal rejects indexes that are not contiguous and one-based", () => {
  for (const idx of [0, 2, "1"]) {
    assert.throws(() => parseJournal(journalText([{ ...first, idx }])), /contiguous idx 1/);
  }
  for (const entries of [[first, first], [first, third]]) {
    assert.throws(() => parseJournal(journalText(entries)), /contiguous idx 2/);
  }
});

void test("parseJournal rejects equal or decreasing timestamps", () => {
  for (const when of [first.when, first.when - 1]) {
    assert.throws(() => parseJournal(journalText([first, { ...second, when }])), /strictly increasing integer timestamp at idx 2/);
  }
});

const showJournal = (ref) => ["show", "--end-of-options", `${ref}:${JOURNAL_PATH}`];
const checkTag = (ref) => ["show-ref", "--exists", "--end-of-options", ref];

void test("readJournalAtRevision prefers fully qualified refs/tags and uses argv for each revision form", () => {
  for (const revision of ["ab12".repeat(10), "HEAD", "v1.2.3", "isolated/1.2.3-iso.4"]) {
    const calls = [];
    const isolated = revision.startsWith("isolated/");
    const resolvedRef = revision.startsWith("v") || isolated ? `refs/tags/${revision}` : revision;
    const result = readJournalAtRevision(revision, {
      cwd: ".",
      run(command, args, options) {
        calls.push({ command, args, ...options });
        return journalText([first]);
      },
    });
    assert.deepEqual(result, { entries: [first], resolvedRef });
    assert.deepEqual(calls.map(({ args }) => args), isolated ? [checkTag(resolvedRef), showJournal(resolvedRef)] : [showJournal(resolvedRef)]);
    for (const { command, cwd, encoding, env, stdio } of calls) {
      assert.equal(command, "git");
      assert.equal(cwd, ".");
      assert.equal(encoding, "utf8");
      assert.equal(env.GIT_NO_LAZY_FETCH, "1");
      assert.deepEqual(stdio, ["ignore", "pipe", "pipe"]);
    }
  }
});

void test("only a missing isolated tag can fall back to its qualified branch", () => {
  const revision = "isolated/1.2.3-iso.4";
  const branch = `refs/heads/${revision}`;
  const tag = `refs/tags/${revision}`;
  const calls = [];
  const result = readJournalAtRevision(revision, { run(_command, args) {
    calls.push(args);
    if (args[0] === "show-ref") throw Object.assign(new Error("missing ref"), { status: 2 });
    return journalText([first]);
  } });
  assert.deepEqual(calls, [checkTag(tag), showJournal(branch)]);
  assert.deepEqual(result, { entries: [first], resolvedRef: branch });

  for (const [input, failAt, expectedCalls] of [
    [revision, "show-ref", [checkTag(tag)]],
    [revision, "show", [checkTag(tag), showJournal(tag)]],
    ["v1.2.3", "show", [showJournal("refs/tags/v1.2.3")]],
  ]) {
    calls.length = 0;
    assert.throws(() => readJournalAtRevision(input, { run(_command, args) {
      calls.push(args);
      if (args[0] === failAt) throw Object.assign(new Error("git failure"), { status: 1 });
    } }), /could not (check|read)/);
    assert.deepEqual(calls, expectedCalls);
  }
});

void test("readJournalAtRevision rejects other revision syntax before invoking git", () => {
  for (const revision of [
    "--help", "-v1.2.3", "HEAD..v1.2.3", "HEAD^", "HEAD:other", "HEAD ", " HEAD", "HEAD\n", "v1. 2.3",
    "a".repeat(39), "A".repeat(40), "main", "v1.2.3-iso.4", "refs/tags/v1.2.3", "isolated/1.2.3-iso.4/extra", null,
    "v01.2.3", "isolated/1.2.3-iso.0", "v1.2", "V1.2.3",
  ]) {
    let calls = 0;
    assert.throws(() => readJournalAtRevision(revision, { run: () => { calls += 1; } }), /Invalid migration revision/);
    assert.equal(calls, 0);
  }
});

void test("preflightReturnToStable returns the comparison with both revisions", () => {
  const isolatedRevision = "isolated/1.2.3-iso.4";
  const stableRevision = "v1.2.4";
  const isolatedResolvedRef = `refs/tags/${isolatedRevision}`;
  const stableResolvedRef = `refs/tags/${stableRevision}`;
  const calls = [];
  const result = preflightReturnToStable({
    isolatedRevision,
    stableRevision,
    run(_command, args) {
      calls.push(args);
      return journalText(args[2] === `${isolatedResolvedRef}:${JOURNAL_PATH}` ? [first] : [first, second]);
    },
  });
  assert.deepEqual(calls, [checkTag(isolatedResolvedRef), showJournal(isolatedResolvedRef), showJournal(stableResolvedRef)]);
  assert.deepEqual(result, {
    ...compare([first], [first, second]), isolatedRevision, stableRevision, isolatedResolvedRef, stableResolvedRef,
  });
});

void test("preflightReturnToStable reports each unreadable side without leaking stderr", () => {
  const isolatedRevision = "a".repeat(40);
  const stableRevision = "HEAD";
  for (const failingSides of [["isolated", "stable"], ["isolated"], ["stable"]]) {
    const calls = [];
    const result = preflightReturnToStable({
      isolatedRevision,
      stableRevision,
      run(_command, args) {
        calls.push(args);
        if (args[2].startsWith(`${isolatedRevision}:`) && failingSides.includes("isolated")) {
          throw Object.assign(new Error("git failed in private/local/path"), { stderr: "private/local/path" });
        }
        if (args[2].startsWith("HEAD:") && failingSides.includes("stable")) return "private/local/path";
        return journalText([first]);
      },
    });
    assert.deepEqual(calls, [showJournal(isolatedRevision), showJournal(stableRevision)]);
    assert.deepEqual(result, {
      ok: false,
      state: "unreadable",
      problems: failingSides.map((side) => side === "isolated"
        ? `isolated side: ${isolatedRevision}: could not read the migration journal at ${isolatedRevision}.`
        : `stable side: ${stableRevision}: invalid migration journal at ${stableRevision}.`),
      isolatedRevision,
      stableRevision,
    });
  }
});

void test("the repository journal is identical to itself and ahead of its previous prefix", () => {
  const stable = readRepositoryJournal();
  assert.ok(stable.length > 1);
  assert.equal(stable[0].idx, 1);
  assert.equal(compareMigrationJournals({ isolated: stable, stable }).state, "identical");
  const result = compareMigrationJournals({ isolated: stable.slice(0, -1), stable });
  assert.equal(result.state, "stable-ahead");
  assert.deepEqual(result.stableOnly, [stable.at(-1).tag]);
});

void test("the latest local stable tag's journal is a prefix of the repository journal", (t) => {
  const tags = execFileSync("git", ["tag", "--list", "v*", "--sort=-version:refname"], { cwd: root, encoding: "utf8" });
  const tag = tags.split("\n").find((value) => value.startsWith("v") && isCanonicalStableVersion(value.slice(1)));
  if (!tag) {
    t.diagnostic("No local stable tags; exercising the comparison with an injected tag fixture instead.");
    const result = preflightReturnToStable({
      isolatedRevision: "v1.2.3",
      stableRevision: "HEAD",
      run: (_command, args) => journalText(args[2].startsWith("HEAD:") ? [first, second] : [first]),
    });
    assert.equal(result.ok, true);
    assert.equal(result.state, "stable-ahead");
    return;
  }

  const result = compareMigrationJournals({ isolated: readJournalAtRevision(tag).entries, stable: readRepositoryJournal() });
  assert.equal(result.ok, true, result.problems.join(" "));
  t.diagnostic(`Compared ${tag} with the repository journal: ${result.state}.`);
});
