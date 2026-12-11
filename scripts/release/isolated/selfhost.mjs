import { isSourceSha, parseIsolatedVersion } from "./identity.mjs";

const registryDigestPattern = /^sha256:[a-f0-9]{64}$/;

export function imagePins(manifest) {
  return manifest.components
    .filter(({ id }) => id.startsWith("image/"))
    .map(({ id, repository, digest }) => {
      if (typeof repository !== "string" || !repository.trim()) {
        throw new Error(`${id} is missing a repository`);
      }
      if (typeof digest !== "string" || !digest.trim()) {
        throw new Error(`${id} is missing a digest`);
      }
      if (!registryDigestPattern.test(digest)) {
        throw new Error(`${id} requires a lowercase SHA-256 OCI image index or manifest digest`);
      }
      return { repository, tag: manifest.version, digest, pinned: `${repository}@${digest}` };
    })
    .sort((a, b) => (a.repository < b.repository ? -1 : a.repository > b.repository ? 1 : 0));
}

export function helmValuesOverlay({ version, sourceSha }) {
  if (!parseIsolatedVersion(version)) throw new Error("Expected an isolated release version");
  if (!isSourceSha(sourceSha)) throw new Error("Expected a 40-character source commit SHA");
  return [
    `# Isolated release: ${version}`,
    `# Source commit: ${sourceSha}`,
    "# Removing this file from the values inputs returns the deployment to the chart default.",
    "# Use the complete stable values without reusing the saved isolated tag.",
    "image:",
    `  tag: ${JSON.stringify(version)}`,
    "",
  ].join("\n");
}

// Helm emits image references as single-line values in block mappings.
// Image references contain no whitespace or quote escapes.
export function renderedImages(renderedYaml) {
  const images = new Set();
  const imageLine = /^[ \t]*(?:-[ \t]+)?image:[ \t]+(?:"([^"\s]+)"|'([^'\s]+)'|([^"'\s#]+))(?:[ \t]+#[^\r\n]*)?[ \t]*$/;
  for (const line of renderedYaml.split(/\r?\n/)) {
    const match = imageLine.exec(line);
    if (match) images.add(match[1] ?? match[2] ?? match[3]);
  }
  return [...images].sort();
}

function splitImageReference(reference) {
  const at = reference.indexOf("@");
  const name = at === -1 ? reference : reference.slice(0, at);
  const digest = at === -1 ? undefined : reference.slice(at + 1);
  const colon = name.lastIndexOf(":");
  // A registry port appears before the last slash, while a tag follows it.
  if (colon > name.lastIndexOf("/")) {
    return { repository: name.slice(0, colon), tag: name.slice(colon + 1), digest };
  }
  return { repository: name, tag: undefined, digest };
}

function effectivePins(manifest, repositoryMap, problems) {
  const pins = imagePins(manifest);
  const repositories = new Set(pins.map(({ repository }) => repository));
  const overrides = new Map();
  for (const [repository, mapped] of Object.entries(repositoryMap ?? {})) {
    if (!repositories.has(repository)) {
      problems.push(`Unknown manifest repository in repositoryMap: ${repository}`);
    } else if (typeof mapped !== "string" || !mapped || /\s/.test(mapped)) {
      problems.push(`Invalid repositoryMap value for ${repository}: expected a repository`);
    } else {
      overrides.set(repository, mapped);
    }
  }
  const effective = new Map();
  for (const { repository, tag, digest } of pins) {
    const mapped = overrides.get(repository) ?? repository;
    if (effective.has(mapped)) problems.push(`Multiple manifest images use repository ${mapped}`);
    else effective.set(mapped, { tag, digest });
  }
  return effective;
}

/** Conservatively scans all rendered text, including stale references mentioned in ConfigMap strings. */
export function verifyRenderedImages(renderedYaml, manifest, { repositoryMap } = {}) {
  const problems = [];
  const verified = new Set();
  let found = false;
  for (const [repository, { tag, digest }] of effectivePins(manifest, repositoryMap, problems)) {
    const tagged = `${repository}:${tag}`;
    const pinned = `${repository}@${digest}`;
    const approved = new Set([tagged, `${tagged}@${digest}`, pinned]);
    // Capture the whole suffix, including malformed digest chains, before comparing it.
    const referencePattern = new RegExp(
      String.raw`(?<=^|[\s"'\[{,=])${RegExp.escape(repository)}[:@][A-Za-z0-9_.:@+\-]*(?![A-Za-z0-9_.:/@+\-])`,
      "g",
    );
    for (const reference of new Set(renderedYaml.match(referencePattern) ?? [])) {
      found = true;
      if (approved.has(reference)) verified.add(reference);
      else problems.push(`${repository}: unapproved image reference ${reference}; expected tag ${tag} or digest ${digest}`);
    }
  }
  if (!found) problems.push("No approved image was found in the rendered text.");
  return { ok: problems.length === 0, problems, verified: [...verified].sort() };
}

/**
 * Each manifest digest must be the OCI image index or manifest digest reported by the registry.
 * Supply running workloads' resolved image IDs as repository references without a runtime scheme.
 * A runtime may report a platform manifest rather than the index; platformDigests maps each
 * index digest to the platform manifest digests verified to belong to that index.
 */
export function verifyDeployedDigests(observed, manifest, { repositoryMap, platformDigests } = {}) {
  const problems = [];
  const verified = new Set();
  const pins = effectivePins(manifest, repositoryMap, problems);
  for (const reference of observed) {
    const { repository, digest } = splitImageReference(reference);
    const expected = pins.get(repository)?.digest;
    if (!expected) continue;
    const platforms = platformDigests?.[expected];
    if (registryDigestPattern.test(digest ?? "") &&
        (digest === expected || (Array.isArray(platforms) && platforms.includes(digest)))) {
      verified.add(reference);
    } else {
      problems.push(`${reference}: expected digest ${expected}, got ${digest || "no digest"}`);
    }
  }
  return { ok: problems.length === 0, problems, verified: [...verified].sort() };
}
