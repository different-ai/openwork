import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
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

void test("readJournalAtRevision uses git show with an argument array for each supported revision", () => {
  for (const revision of ["Ab12".repeat(10), "HEAD", "v1.2.3", "isolated/1.2.3-iso.4"]) {
    const result = readJournalAtRevision(revision, {
      cwd: ".",
      run(command, args, { cwd, encoding, env }) {
        assert.equal(command, "git");
        assert.deepEqual(args, ["show", `${revision}:${JOURNAL_PATH}`]);
        assert.equal(cwd, ".");
        assert.equal(encoding, "utf8");
        assert.equal(env.GIT_NO_LAZY_FETCH, "1");
        return journalText([first]);
      },
    });
    assert.deepEqual(result, [first]);
  }
});

void test("readJournalAtRevision rejects other revision syntax before invoking git", () => {
  for (const revision of [
    "--help", "-v1.2.3", "HEAD..v1.2.3", "HEAD^", "HEAD:other", "HEAD ", " HEAD", "HEAD\n", "v1. 2.3",
    "a".repeat(39), "main", "v1.2.3-iso.4", "refs/tags/v1.2.3", "isolated/1.2.3-iso.4/extra", null,
  ]) {
    assert.throws(() => readJournalAtRevision(revision, { run: () => assert.fail("git should not run") }), /Invalid migration revision/);
  }
});

void test("preflightReturnToStable returns the comparison with both revisions", () => {
  const isolatedRevision = "isolated/1.2.3-iso.4";
  const stableRevision = "v1.2.4";
  const revisions = [];
  const result = preflightReturnToStable({
    isolatedRevision,
    stableRevision,
    run(_command, [_show, object]) {
      const revision = object.split(":")[0];
      revisions.push(revision);
      return journalText(revision === isolatedRevision ? [first] : [first, second]);
    },
  });
  assert.deepEqual(revisions, [isolatedRevision, stableRevision]);
  assert.deepEqual(result, { ...compare([first], [first, second]), isolatedRevision, stableRevision });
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
  const tag = tags.split("\n").find((value) => /^v\d+\.\d+\.\d+$/.test(value));
  if (!tag) {
    t.diagnostic("No local stable tags; exercising the comparison with an injected tag fixture instead.");
    const result = preflightReturnToStable({
      isolatedRevision: "v1.2.3",
      stableRevision: "HEAD",
      run: (_command, [_show, object]) => journalText(object.startsWith("HEAD:") ? [first, second] : [first]),
    });
    assert.equal(result.ok, true);
    assert.equal(result.state, "stable-ahead");
    return;
  }

  const result = compareMigrationJournals({ isolated: readJournalAtRevision(tag), stable: readRepositoryJournal() });
  assert.equal(result.ok, true, result.problems.join(" "));
  t.diagnostic(`Compared ${tag} with the repository journal: ${result.state}.`);
});
