/**
 * Identity rules for an isolated release: a build of one approved commit that
 * a single deployment opts into, outside the stable release line.
 *
 * The version is `X.Y.Z-iso.N`. `X.Y.Z` is the stable release that will
 * supersede it, so semantic-version precedence gives
 * `current stable < X.Y.Z-iso.N < X.Y.Z` and the deployment rejoins the
 * stable line through an ordinary update. The label is fixed so a version
 * can never name a customer.
 */
import { compareStableVersions, highestStableVersion, parseStableVersion } from "../versions.mjs";

export const ISOLATED_LABEL = "iso";
export const ISOLATED_VERSION_PATTERN = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-iso\.([1-9]\d*)$/;
export const ISOLATED_TAG_PREFIX = "isolated/";
const CANONICAL_STABLE_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SOURCE_SHA_PATTERN = /^[0-9a-f]{40}$/;

/** `{ base, sequence }` for `X.Y.Z-iso.N`, or null for anything else. */
export function parseIsolatedVersion(value) {
  const match = typeof value === "string" ? ISOLATED_VERSION_PATTERN.exec(value) : null;
  if (!match) return null;
  const sequence = Number(match[2]);
  return Number.isSafeInteger(sequence) && isCanonicalStableVersion(match[1]) ? { base: match[1], sequence } : null;
}

/** `X.Y.Z` without leading zeros, every part an exactly representable integer. */
export function isCanonicalStableVersion(value) {
  return typeof value === "string"
    && CANONICAL_STABLE_PATTERN.test(value)
    && value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

export function isSourceSha(value) {
  return typeof value === "string" && SOURCE_SHA_PATTERN.test(value);
}

function comparable(value) {
  if (isCanonicalStableVersion(value)) return { base: value, sequence: Number.POSITIVE_INFINITY };
  const isolated = parseIsolatedVersion(value);
  if (isolated) return isolated;
  throw new Error(`Not a stable or isolated release version: ${String(value)}`);
}

/**
 * Semantic-version precedence over stable (`X.Y.Z`) and isolated
 * (`X.Y.Z-iso.N`) versions. Returns -1, 0 or 1 and throws on any other format.
 */
export function compareReleaseVersions(left, right) {
  const a = comparable(left);
  const b = comparable(right);
  const base = Math.sign(compareStableVersions(a.base, b.base));
  if (base !== 0) return base;
  if (a.sequence === b.sequence) return 0;
  return a.sequence < b.sequence ? -1 : 1;
}

/** The git ref name reserved for an isolated release. No `v*` filter matches it. */
export function isolatedTagFor(version) {
  if (!parseIsolatedVersion(version)) throw new Error(`Not an isolated release version: ${String(version)}`);
  return `${ISOLATED_TAG_PREFIX}${version}`;
}

/**
 * An isolated version is publishable only inside the window
 * `current stable < version < successor`. The successor is the version's own
 * base, which must not have been released yet.
 */
export function validateOrderingWindow({ version, stableVersions }) {
  const problems = [];
  const released = [];
  for (const stable of Array.isArray(stableVersions) ? stableVersions : []) {
    if (isCanonicalStableVersion(stable)) {
      released.push(stable);
    } else if (parseStableVersion(stable)) {
      problems.push(`Released stable version ${stable} is not canonical.`);
    }
  }
  const isolated = parseIsolatedVersion(version);
  if (!isolated) {
    problems.push(`Version ${String(version)} is not an isolated release version (expected X.Y.Z-${ISOLATED_LABEL}.N).`);
    return { ok: false, currentStable: null, successor: null, problems };
  }
  const currentStable = highestStableVersion(released);
  if (!currentStable) {
    problems.push("No stable release exists to order the isolated version against.");
    return { ok: false, currentStable: null, successor: isolated.base, problems };
  }
  if (compareStableVersions(isolated.base, currentStable) <= 0) {
    problems.push(
      `Version ${version} does not sort above the current stable ${currentStable}. `
        + "Its base must be a stable version that has not been released.",
    );
  }
  return { ok: problems.length === 0, currentStable, successor: isolated.base, problems };
}
