type DomainDraft = { text: string; enabled: boolean }
const pending = new WeakMap<object, { saved: string; draft: DomainDraft; until: number }>()

export function domainDraft(visit: object | undefined, saved: string) {
  const entry = visit && pending.get(visit)
  if (entry && entry.saved === saved && entry.until > Date.now()) return entry.draft
  discardDomainDraft(visit)
}

export function saveDomainDraft(visit: object | undefined, saved: string, draft: DomainDraft) {
  if (!visit) return
  if (draft.text === saved && draft.enabled === Boolean(saved)) return discardDomainDraft(visit)
  pending.set(visit, { saved, draft, until: Date.now() + 10 * 60_000 })
}

export function discardDomainDraft(visit: object | undefined) {
  if (visit) pending.delete(visit)
}
