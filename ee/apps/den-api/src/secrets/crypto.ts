import * as crypto from "node:crypto"
import { Buffer } from "node:buffer"
import type { OrgSecretBoundary, OrgSecretType } from "@openwork-ee/den-db/schema"
import { env } from "../env.js"

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")
const OPENSSH_MAGIC = "openssh-key-v1\0"

export type SecretKeyProvider = "local_hkdf_v1" | "rsa_oaep_v1"

export type SecretAadContext = {
  organizationId: string
  secretId: string
  version: number
  secretType: OrgSecretType
  targetKey: string
  executionBoundary: OrgSecretBoundary
}

export type SealedSecretEnvelope = {
  keyProvider: SecretKeyProvider
  wrappedDek: string
  iv: string
  authTag: string
  ciphertext: string
}

export type SecretKeyRing = {
  masterKey?: string
  brokerPublicKeyPem?: string
  brokerPrivateKeyPem?: string
}

export class SecretBrokerDecryptUnavailableError extends Error {
  readonly code = "broker_private_key_required"
  constructor() {
    super("This server holds only the write-only public key and cannot decrypt stored secrets.")
  }
}

export class SecretIntegrityError extends Error {
  readonly code = "secret_integrity_failed"
  constructor() {
    super("Stored secret integrity check failed; target or envelope metadata does not match the ciphertext.")
  }
}

export function buildSecretAad(input: SecretAadContext): Buffer {
  return Buffer.from(
    [
      "openwork-secret-v1",
      input.organizationId,
      input.secretId,
      String(input.version),
      input.secretType,
      input.targetKey,
      input.executionBoundary,
    ].join("|"),
    "utf8",
  )
}

function defaultKeyRing(): SecretKeyRing {
  return {
    masterKey: env.dbEncryptionKey,
    brokerPublicKeyPem: env.secretsBrokerPublicKey,
    brokerPrivateKeyPem: env.secretsBrokerPrivateKey,
  }
}

function deriveOrgKek(masterKey: string | undefined, organizationId: string): Buffer {
  const material = masterKey?.trim()
  if (!material || material.length < 32) {
    throw new Error("DEN_DB_ENCRYPTION_KEY is required when DEN_SECRETS_BROKER_PUBLIC_KEY is not set")
  }
  const derived = crypto.hkdfSync(
    "sha256",
    Buffer.from(material, "utf8"),
    Buffer.from(organizationId, "utf8"),
    Buffer.from("openwork-org-secret-kek-v1", "utf8"),
    32,
  )
  return Buffer.from(derived)
}

export function sealOrgSecretValue(
  plaintext: string,
  context: SecretAadContext,
  keys: SecretKeyRing = defaultKeyRing(),
): SealedSecretEnvelope {
  const dek = crypto.randomBytes(32)
  const iv = crypto.randomBytes(12)
  const aad = buildSecretAad(context)
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", new Uint8Array(dek), new Uint8Array(iv))
    cipher.setAAD(new Uint8Array(aad))
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
    const authTag = cipher.getAuthTag()

    const publicPem = keys.brokerPublicKeyPem?.trim()
    if (publicPem) {
      const wrapped = crypto.publicEncrypt(
        {
          key: publicPem.replace(/\\n/g, "\n"),
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        new Uint8Array(dek),
      )
      return {
        keyProvider: "rsa_oaep_v1",
        wrappedDek: wrapped.toString("base64"),
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64"),
        ciphertext: encrypted.toString("base64"),
      }
    }

    const kek = deriveOrgKek(keys.masterKey, context.organizationId)
    const wrapIv = crypto.randomBytes(12)
    try {
      const wrapCipher = crypto.createCipheriv("aes-256-gcm", new Uint8Array(kek), new Uint8Array(wrapIv))
      wrapCipher.setAAD(new Uint8Array(aad))
      const wrappedBytes = Buffer.concat([wrapCipher.update(new Uint8Array(dek)), wrapCipher.final()])
      const wrapTag = wrapCipher.getAuthTag()
      return {
        keyProvider: "local_hkdf_v1",
        wrappedDek: `${wrapIv.toString("base64")}.${wrapTag.toString("base64")}.${wrappedBytes.toString("base64")}`,
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64"),
        ciphertext: encrypted.toString("base64"),
      }
    } finally {
      kek.fill(0)
    }
  } finally {
    dek.fill(0)
  }
}

export function openOrgSecretValue(
  envelope: SealedSecretEnvelope,
  context: SecretAadContext,
  keys: SecretKeyRing = defaultKeyRing(),
): string {
  const aad = buildSecretAad(context)
  let dek: Buffer | null = null
  try {
    if (envelope.keyProvider === "rsa_oaep_v1") {
      const privatePem = keys.brokerPrivateKeyPem?.trim()
      if (!privatePem) throw new SecretBrokerDecryptUnavailableError()
      dek = crypto.privateDecrypt(
        {
          key: privatePem.replace(/\\n/g, "\n"),
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        new Uint8Array(Buffer.from(envelope.wrappedDek, "base64")),
      )
    } else if (envelope.keyProvider === "local_hkdf_v1") {
      const [wrapIvB64, wrapTagB64, wrappedB64, ...extra] = envelope.wrappedDek.split(".")
      if (!wrapIvB64 || !wrapTagB64 || !wrappedB64 || extra.length > 0) {
        throw new Error("Malformed wrapped DEK")
      }
      const kek = deriveOrgKek(keys.masterKey, context.organizationId)
      try {
        const unwrap = crypto.createDecipheriv(
          "aes-256-gcm",
          new Uint8Array(kek),
          new Uint8Array(Buffer.from(wrapIvB64, "base64")),
        )
        unwrap.setAAD(new Uint8Array(aad))
        unwrap.setAuthTag(new Uint8Array(Buffer.from(wrapTagB64, "base64")))
        dek = Buffer.concat([unwrap.update(Buffer.from(wrappedB64, "base64")), unwrap.final()])
      } finally {
        kek.fill(0)
      }
    } else {
      throw new Error(`Unsupported secret key provider: ${String(envelope.keyProvider)}`)
    }

    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      new Uint8Array(dek),
      new Uint8Array(Buffer.from(envelope.iv, "base64")),
    )
    decipher.setAAD(new Uint8Array(aad))
    decipher.setAuthTag(new Uint8Array(Buffer.from(envelope.authTag, "base64")))
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ])
    return decrypted.toString("utf8")
  } catch (error) {
    if (error instanceof SecretBrokerDecryptUnavailableError) throw error
    throw new SecretIntegrityError()
  } finally {
    dek?.fill(0)
  }
}

function readSshBytes(buf: Buffer, offset: number): { value: Buffer; next: number } {
  if (offset + 4 > buf.length) throw new Error("Truncated OpenSSH key")
  const length = buf.readUInt32BE(offset)
  const start = offset + 4
  const end = start + length
  if (end > buf.length) throw new Error("Truncated OpenSSH key field")
  return { value: buf.subarray(start, end), next: end }
}

function writeSshString(value: Buffer | string): Buffer {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value
  const len = Buffer.alloc(4)
  len.writeUInt32BE(bytes.length, 0)
  return Buffer.concat([len, bytes])
}

function ed25519SshWireBlob(rawPub32: Buffer): Buffer {
  return Buffer.concat([writeSshString("ssh-ed25519"), writeSshString(rawPub32)])
}

export type ParsedSshPrivateKey = {
  keyObject: crypto.KeyObject
  algorithm: "ssh-ed25519" | "rsa-sha2-256" | "ecdsa-sha2-nistp256"
  publicKey: string
  fingerprint: string
}

export function parseSshPrivateKey(rawInput: string): ParsedSshPrivateKey {
  const trimmed = rawInput.trim()
  if (trimmed.includes("-----BEGIN OPENSSH PRIVATE KEY-----")) {
    const body = trimmed
      .replace(/-----BEGIN OPENSSH PRIVATE KEY-----/, "")
      .replace(/-----END OPENSSH PRIVATE KEY-----/, "")
      .replace(/\s+/g, "")
    const raw = Buffer.from(body, "base64")
    if (raw.subarray(0, OPENSSH_MAGIC.length).toString("latin1") !== OPENSSH_MAGIC) {
      throw new Error("Invalid OpenSSH private key header")
    }
    let pos = OPENSSH_MAGIC.length
    const cipher = readSshBytes(raw, pos)
    pos = cipher.next
    const kdf = readSshBytes(raw, pos)
    pos = kdf.next
    const kdfOpts = readSshBytes(raw, pos)
    pos = kdfOpts.next
    if (cipher.value.toString("utf8") !== "none" || kdf.value.toString("utf8") !== "none") {
      throw new Error("Passphrase-encrypted OpenSSH keys are not supported; supply an unencrypted key")
    }
    if (pos + 4 > raw.length || raw.readUInt32BE(pos) !== 1) {
      throw new Error("Expected a single key in OpenSSH private key")
    }
    pos += 4
    const pubBlob = readSshBytes(raw, pos)
    pos = pubBlob.next
    const privBlob = readSshBytes(raw, pos)

    let privPos = 0
    if (privBlob.value.length < 8) throw new Error("Truncated OpenSSH private key section")
    const check1 = privBlob.value.readUInt32BE(0)
    const check2 = privBlob.value.readUInt32BE(4)
    if (check1 !== check2) throw new Error("Corrupted OpenSSH private key checksum")
    privPos = 8
    const keyType = readSshBytes(privBlob.value, privPos)
    privPos = keyType.next
    if (keyType.value.toString("utf8") !== "ssh-ed25519") {
      throw new Error("OpenSSH format currently supports ssh-ed25519 keys; use PKCS#8 PEM for RSA or ECDSA")
    }
    const pubRaw = readSshBytes(privBlob.value, privPos)
    privPos = pubRaw.next
    const privRaw = readSshBytes(privBlob.value, privPos)
    if (pubRaw.value.length !== 32 || privRaw.value.length !== 64) {
      throw new Error("Invalid Ed25519 key lengths in OpenSSH key")
    }
    const seed32 = privRaw.value.subarray(0, 32)
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed32])
    try {
      const keyObject = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })
      const digest = crypto.createHash("sha256").update(pubBlob.value).digest("base64").replace(/=+$/, "")
      return {
        keyObject,
        algorithm: "ssh-ed25519",
        publicKey: `ssh-ed25519 ${pubBlob.value.toString("base64")}`,
        fingerprint: `SHA256:${digest}`,
      }
    } finally {
      pkcs8.fill(0)
    }
  }

  const keyObject = crypto.createPrivateKey(trimmed)
  const pubObject = crypto.createPublicKey(keyObject)
  if (keyObject.asymmetricKeyType === "ed25519") {
    const spki = pubObject.export({ format: "der", type: "spki" })
    const rawPub32 = Buffer.from(spki).subarray(-32)
    const wire = ed25519SshWireBlob(rawPub32)
    const digest = crypto.createHash("sha256").update(wire).digest("base64").replace(/=+$/, "")
    return {
      keyObject,
      algorithm: "ssh-ed25519",
      publicKey: `ssh-ed25519 ${wire.toString("base64")}`,
      fingerprint: `SHA256:${digest}`,
    }
  }
  if (keyObject.asymmetricKeyType === "rsa") {
    const spki = Buffer.from(pubObject.export({ format: "der", type: "spki" }))
    const digest = crypto.createHash("sha256").update(spki).digest("base64").replace(/=+$/, "")
    return {
      keyObject,
      algorithm: "rsa-sha2-256",
      publicKey: pubObject.export({ format: "pem", type: "spki" }).toString().trim(),
      fingerprint: `SHA256:${digest}`,
    }
  }
  if (keyObject.asymmetricKeyType === "ec") {
    const spki = Buffer.from(pubObject.export({ format: "der", type: "spki" }))
    const digest = crypto.createHash("sha256").update(spki).digest("base64").replace(/=+$/, "")
    return {
      keyObject,
      algorithm: "ecdsa-sha2-nistp256",
      publicKey: pubObject.export({ format: "pem", type: "spki" }).toString().trim(),
      fingerprint: `SHA256:${digest}`,
    }
  }
  throw new Error(`Unsupported SSH private key algorithm: ${String(keyObject.asymmetricKeyType)}`)
}

export function signSshChallenge(privateKeyText: string, challenge: Buffer): {
  signatureBase64: string
  algorithm: "ssh-ed25519" | "rsa-sha2-256" | "ecdsa-sha2-nistp256"
  publicKey: string
  fingerprint: string
} {
  const parsed = parseSshPrivateKey(privateKeyText)
  const sig =
    parsed.algorithm === "ssh-ed25519"
      ? crypto.sign(null, new Uint8Array(challenge), parsed.keyObject)
      : crypto.sign("sha256", new Uint8Array(challenge), parsed.keyObject)
  return {
    signatureBase64: sig.toString("base64"),
    algorithm: parsed.algorithm,
    publicKey: parsed.publicKey,
    fingerprint: parsed.fingerprint,
  }
}

export function scrubSecretValueFromText(text: string, secretValue: string): string {
  const trimmed = secretValue.trim()
  if (!text || trimmed.length < 4) return text
  const candidates = new Set<string>([
    secretValue,
    trimmed,
    Buffer.from(trimmed, "utf8").toString("base64"),
    encodeURIComponent(trimmed),
  ])
  let output = text
  for (const needle of candidates) {
    if (needle.length >= 4 && output.includes(needle)) {
      output = output.split(needle).join("[secret]")
    }
  }
  return output
}
