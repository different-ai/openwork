export function githubDiscoveryResult(skippedCount: number) {
  if (skippedCount === 0) {
    return { kind: "clean", title: "Discovery applied", skippedHeading: null } as const;
  }
  return {
    kind: "partial",
    title: `Sync finished with ${skippedCount} ${skippedCount === 1 ? "skill" : "skills"} skipped`,
    skippedHeading: "Skipped skills",
  } as const;
}
