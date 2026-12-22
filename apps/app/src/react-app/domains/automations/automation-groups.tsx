interface PlacedTask {
  revision: { executionTarget?: "cloud" | "desktop" | null }
}

export function groupByComputer<T extends PlacedTask>(items: readonly T[], group: boolean) {
  const main: T[] = []
  const desktop: T[] = []
  for (const item of items) {
    if (group && item.revision.executionTarget !== "cloud") desktop.push(item)
    else main.push(item)
  }
  return { main, desktop }
}
