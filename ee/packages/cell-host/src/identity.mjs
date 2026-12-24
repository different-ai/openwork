import { createHash, createHmac } from "node:crypto"

/** @param {string} script @param {string} className */
export function celldNamespaceKey(script, className) {
  return `cells:v1:${Buffer.byteLength(script)}:${script}:${className}`
}

/** @param {string} namespaceKey @param {string} name */
export function cellId(namespaceKey, name) {
  const key = createHash("sha256").update(namespaceKey).digest()
  const mac = (value) => createHmac("sha256", key).update(value).digest().subarray(0, 16)
  const id = mac(name)
  return Buffer.concat([id, mac(id)]).toString("hex")
}

/** Bucket directory, not the namespace used for deriving IDs. @param {string} namespaceKey */
export function namespaceHash(namespaceKey) {
  const hash = createHash("sha256")
  for (const part of ["workerd cluster namespace v1", "", namespaceKey]) {
    const length = Buffer.alloc(8)
    length.writeBigUInt64BE(BigInt(Buffer.byteLength(part)))
    hash.update(length).update(part)
  }
  return hash.digest().subarray(0, 16).toString("base64url")
}
