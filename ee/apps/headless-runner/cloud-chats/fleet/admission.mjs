// Both the deployed worker and its loopback relay use this exact audience.
// Den still decides whether each authenticated member may use Web and Cloud chats.
export function memberHashes(value = "") {
  if (value === "none") return ""
  if (typeof value !== "string" || (value && !/^[a-f0-9]{64}(,[a-f0-9]{64}){0,99}$/.test(value))) {
    throw new Error("Expected a comma-separated list of Cloud chat member fingerprints.")
  }
  return value
}

export async function admitsOwner(owner, org, hashes) {
  if (typeof owner !== "string" || !/^org_[0-9a-z]{26}:usr_[0-9a-z]{26}$/.test(owner)) return false
  if (owner.startsWith(`${org}:`)) return true
  if (!hashes) return false
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(owner))
  const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("")
  return hashes.split(",").includes(hash)
}
