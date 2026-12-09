import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const JOURNAL_PATH = "ee/packages/den-db/drizzle/meta/_journal.json";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const revisionPattern = /^(?:[a-fA-F0-9]{40}|HEAD|v\d+\.\d+\.\d+|isolated\/\d+\.\d+\.\d+-iso\.\d+)$/;

export function parseJournal(text) {
  const journal = JSON.parse(text);
  if (!Array.isArray(journal?.entries)) {
    throw new Error("Invalid migration journal: expected an entries array.");
  }

  return journal.entries.map((entry, index, entries) => {
    // The Den journal and packaged bootstrap use one-based migration indexes.
    const idx = index + 1;
    if (entry?.idx !== idx) {
      throw new Error(`Invalid migration journal: expected contiguous idx ${idx}.`);
    }
    const { tag, when } = entry;
    if (typeof tag !== "string" || tag.trim().length === 0) {
      throw new Error(`Invalid migration journal: expected a tag at idx ${idx}.`);
    }
    if (!Number.isSafeInteger(when) || (index > 0 && when <= entries[index - 1].when)) {
      throw new Error(`Invalid migration journal: expected a strictly increasing integer timestamp at idx ${idx}.`);
    }
    return { idx, tag, when };
  });
}

// This compares journal metadata, not SQL hashes or live database receipts.
export function compareMigrationJournals({ isolated, stable }) {
  let common = 0;
  while (common < isolated.length && common < stable.length) {
    const left = isolated[common];
    const right = stable[common];
    if (left.idx !== right.idx || left.tag !== right.tag || left.when !== right.when) break;
    common += 1;
  }

  const isolatedOnly = isolated.slice(common).map(({ tag }) => tag);
  const stableOnly = stable.slice(common).map(({ tag }) => tag);
  const problems = [];
  let divergesAt = null;
  let state = "identical";
  if (isolatedOnly.length && stableOnly.length) {
    const left = isolated[common];
    const right = stable[common];
    divergesAt = left.idx;
    state = "divergent";
    problems.push(
      `Migration histories diverge at idx ${divergesAt}: ` +
      `isolated has ${left.tag} (${left.when}), stable has ${right.tag} (${right.when}).`,
    );
  } else if (isolatedOnly.length) {
    state = "isolated-ahead";
    problems.push(
      `The isolated migration history is ahead of stable: ${isolatedOnly.join(", ")}. ` +
      "The fix must land on the stable line first, or choose a later stable release with the matching history.",
    );
  } else if (stableOnly.length) {
    state = "stable-ahead";
  }

  return { ok: problems.length === 0, state, problems, isolatedOnly, stableOnly, divergesAt };
}

export function readJournalAtRevision(revision, { cwd = root, run = execFileSync } = {}) {
  if (typeof revision !== "string" || /\s/.test(revision) || !revisionPattern.test(revision)) {
    throw new Error("Invalid migration revision: expected a 40-hex SHA, HEAD, vX.Y.Z, or isolated/X.Y.Z-iso.N.");
  }
  const text = run("git", ["show", `${revision}:${JOURNAL_PATH}`], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
  return parseJournal(text);
}

export function preflightReturnToStable({ isolatedRevision, stableRevision, cwd, run }) {
  const isolated = readJournalAtRevision(isolatedRevision, { cwd, run });
  const stable = readJournalAtRevision(stableRevision, { cwd, run });
  return { ...compareMigrationJournals({ isolated, stable }), isolatedRevision, stableRevision };
}
