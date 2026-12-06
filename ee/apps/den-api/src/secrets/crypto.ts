import * as crypto from "node:crypto"
import { Buffer } from "node:buffer"
import type { OrgSecretBoundary, OrgSecretType } from "@openwork-ee/den-db/schema"
import { env } from "../env.js"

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
