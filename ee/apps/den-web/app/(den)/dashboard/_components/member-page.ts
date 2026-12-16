const PAGE_SIZE = 50

export function memberPage<T extends { user: { name?: string | null; email: string } }>(
  members: readonly T[], filter: string, requested: number, paginate = true,
) {
  const needle = filter.trim().toLocaleLowerCase()
  const matches = needle
    ? members.filter(({ user }) => ((user.name ?? "") + " " + user.email).toLocaleLowerCase().includes(needle))
    : members
  const pages = paginate ? Math.max(1, Math.ceil(matches.length / PAGE_SIZE)) : 1
  const page = Math.min(Math.max(0, requested), pages - 1)
  return { page, pages, rows: pages === 1 ? matches : matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) }
}
