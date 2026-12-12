export function countDiscoveryItems(items: readonly unknown[]): number {
  const ids = new Set<string>();
  for (const item of items) {
    if (item && typeof item === "object" && "id" in item && typeof item.id === "string" && item.id.trim()) {
      ids.add(item.id);
    }
  }
  return ids.size;
}

export function githubDiscoveryResult(skippedCount: number, syncedItemCount: number) {
  if (skippedCount === 0) {
    return { kind: "clean", title: "Discovery applied", skippedHeading: null, successSummary: null } as const;
  }
  return {
    kind: "partial",
    title: `Discovery applied with ${skippedCount} ${skippedCount === 1 ? "skill" : "skills"} skipped`,
    skippedHeading: "Skipped skills",
    successSummary: syncedItemCount === 0
      ? "No items synced"
      : `${syncedItemCount} ${syncedItemCount === 1 ? "item" : "items"} synced or already up to date`,
  } as const;
}
