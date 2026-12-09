/**
 * Compares journal metadata (index, tag, timestamp) between two source revisions.
 * This does not hash migration SQL or read the live database's applied migrations.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ISOLATED_TAG_PREFIX, isCanonicalStableVersion, isSourceSha, parseIsolatedVersion } from "./identity.mjs";

export const JOURNAL_PATH = "ee/packages/den-db/drizzle/meta/_journal.json";

const root = fileURLToPath(new URL("../../..", import.meta.url));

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
  const clean = typeof revision === "string" && !/\s/.test(revision);
  const stableTag = clean && revision.startsWith("v") && isCanonicalStableVersion(revision.slice(1));
  const isolatedTag = clean && revision.startsWith(ISOLATED_TAG_PREFIX) &&
    parseIsolatedVersion(revision.slice(ISOLATED_TAG_PREFIX.length));
  if (!clean || !(revision === "HEAD" || isSourceSha(revision) || stableTag || isolatedTag)) {
    const label = typeof revision === "string" ? JSON.stringify(revision) : "(not a string)";
    throw new Error(`Invalid migration revision ${label}: expected a lowercase 40-hex SHA, HEAD, vX.Y.Z, or isolated/X.Y.Z-iso.N.`);
  }
  const options = {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  };
  let resolvedRef = stableTag || isolatedTag ? `refs/tags/${revision}` : revision;
  if (isolatedTag) {
    try {
      run("git", ["show-ref", "--exists", "--end-of-options", resolvedRef], options);
    } catch (error) {
      // Only exit status 2 means the reference is absent. Other failures must not select a branch.
      if (error?.status !== 2) throw new Error(`${revision}: could not check the isolated tag.`);
      resolvedRef = `refs/heads/${revision}`;
    }
  }
  let text;
  try {
    text = run("git", ["show", "--end-of-options", `${resolvedRef}:${JOURNAL_PATH}`], options);
  } catch {
    throw new Error(`${revision}: could not read the migration journal at ${resolvedRef}.`);
  }
  try {
    return { entries: parseJournal(text), resolvedRef };
  } catch {
    throw new Error(`${revision}: invalid migration journal at ${resolvedRef}.`);
  }
}

export function preflightReturnToStable({ isolatedRevision, stableRevision, cwd, run }) {
  const problems = [];
  const readSide = (side, revision) => {
    try {
      return readJournalAtRevision(revision, { cwd, run });
    } catch (error) {
      problems.push(`${side} side: ${error.message}`);
      return null;
    }
  };
  const isolated = readSide("isolated", isolatedRevision);
  const stable = readSide("stable", stableRevision);
  if (!isolated || !stable) {
    return { ok: false, state: "unreadable", problems, isolatedRevision, stableRevision };
  }
  return {
    ...compareMigrationJournals({ isolated: isolated.entries, stable: stable.entries }),
    isolatedRevision,
    stableRevision,
    isolatedResolvedRef: isolated.resolvedRef,
    stableResolvedRef: stable.resolvedRef,
  };
}
