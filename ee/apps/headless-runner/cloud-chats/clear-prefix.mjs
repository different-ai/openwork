export async function clearPrefix(storage, prefix) {
  for (;;) {
    const batch = await storage.list({ prefix, limit: 32 })
    if (!batch.size) return
    await storage.delete([...batch.keys()])
  }
}
