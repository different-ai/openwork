export function parseSkillCurrentSource(value: unknown) {
  if (!value || typeof value !== "object" || !("provider" in value) || value.provider !== "github"
    || !("repositoryOwner" in value) || typeof value.repositoryOwner !== "string"
    || !("repositoryName" in value) || typeof value.repositoryName !== "string"
    || !("webUrl" in value) || typeof value.webUrl !== "string") return null;

  const { repositoryOwner, repositoryName } = value;
  if (!/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(repositoryOwner)
    || !/^[a-z\d_.-]+$/i.test(repositoryName) || repositoryName === "." || repositoryName === "..") return null;
  try {
    const url = new URL(value.webUrl);
    if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash) return null;
    const prefix = `/${repositoryOwner}/${repositoryName}/`;
    if (!url.pathname.startsWith(prefix)) return null;
    const segments = url.pathname.slice(prefix.length).split("/");
    if (segments.some((segment) => !segment)) return null;
    if (segments[0] === "blob" && segments.length >= 3) {
      return { repository: `${repositoryOwner}/${repositoryName}`, href: url.href, actionLabel: "Open file" };
    }
    if (segments[0] === "tree" && segments.length === 2) {
      return { repository: `${repositoryOwner}/${repositoryName}`, href: url.href, actionLabel: "Open repository" };
    }
  } catch {
    return null;
  }
  return null;
}
