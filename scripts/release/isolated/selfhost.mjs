import { isSourceSha, parseIsolatedVersion } from "./identity.mjs";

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

export function verifyRenderedImages(renderedYaml, manifest) {
  const repositories = new Set(imagePins(manifest).map(({ repository }) => repository));
  const problems = [];
  for (const reference of renderedImages(renderedYaml)) {
    const { repository, tag } = splitImageReference(reference);
    if (repositories.has(repository) && tag !== manifest.version) {
      problems.push(`${reference}: expected tag ${manifest.version}, got ${tag || "no tag"}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

export function verifyDeployedDigests(observed, manifest) {
  const digests = new Map(imagePins(manifest).map(({ repository, digest }) => [repository, digest]));
  const problems = [];
  for (const reference of observed) {
    const { repository, digest } = splitImageReference(reference);
    const expected = digests.get(repository);
    if (expected && digest !== expected) {
      problems.push(`${reference}: expected digest ${expected}, got ${digest || "no digest"}`);
    }
  }
  return { ok: problems.length === 0, problems };
}
