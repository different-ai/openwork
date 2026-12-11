const githubWebOrigin = "https://github.com"

function encodePathSegment(value: string) {
  if (!value || value === "." || value === ".." || /[\\/\p{Cc}]/u.test(value)) return null
  try {
    return encodeURIComponent(value)
  } catch {
    return null
  }
}

export function githubSkillSource(input: { repositoryFullName: string; branch: string; path: string | null }) {
  const [repositoryOwner, repositoryName, ...rest] = input.repositoryFullName.split("/")
  if (!repositoryOwner || !repositoryName || rest.length > 0
    || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(repositoryOwner)
    || !/^[a-z\d_.-]+$/i.test(repositoryName)) return undefined
  const owner = encodePathSegment(repositoryOwner)
  const name = encodePathSegment(repositoryName)
  const branch = input.branch
  const refSegments = branch.split("/")
  if (!owner || !name || branch === "HEAD" || branch === "@" || branch.endsWith(".") || branch.includes("..") || branch.includes("@{")
    || /^[/-]/.test(branch) || /[ ~^:?*[\\\p{Cc}]/u.test(branch)
    || refSegments.some((segment) => !segment || segment.startsWith(".") || segment.endsWith(".lock") || !encodePathSegment(segment))) return undefined

  const repositoryUrl = `${githubWebOrigin}/${owner}/${name}`
  const ref = encodeURIComponent(branch)
  const pathSegments = input.path?.split("/").map(encodePathSegment)
  const hasFile = pathSegments?.length && pathSegments.every((segment) => segment !== null)
  return {
    provider: "github" as const,
    repositoryOwner,
    repositoryName,
    repositoryUrl,
    branch,
    ...(hasFile && input.path ? { path: input.path } : {}),
    webUrl: hasFile ? `${repositoryUrl}/blob/${ref}/${pathSegments.join("/")}` : `${repositoryUrl}/tree/${ref}`,
  }
}
