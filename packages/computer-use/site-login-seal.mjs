import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";

const INFO = Buffer.from("openwork/site-login/v1", "utf8");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const invalid = () => new Error("The sealed website logins could not be opened.");
const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;
const fields = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function decode(value, limit) {
  if (!text(value, limit)) throw invalid();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw invalid();
  return bytes;
}

function publicFromRaw(bytes) {
  if (bytes.length !== 32) throw invalid();
  return createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "X25519", x: bytes.toString("base64url") } });
}

function deriveKey(privateKey, publicKey, ephemeral, recipient) {
  return Buffer.from(hkdfSync("sha256", diffieHellman({ privateKey, publicKey }), Buffer.concat([ephemeral, recipient]), INFO, 32));
}

function validate(payload) {
  if (!fields(payload, ["v", "sessionId", "origin", "expiresAt", "logins"]) || payload.v !== 1
    || !text(payload.sessionId, 256) || !text(payload.origin, 2048) || !Number.isFinite(payload.expiresAt)
    || !Array.isArray(payload.logins) || payload.logins.length < 1 || payload.logins.length > 10
    || !payload.logins.every((login) => fields(login, ["name", "username", "label", "version", "value"])
      && text(login.name, 64) && text(login.username, 255) && text(login.label, 80) && text(login.value, 4096)
      && Number.isSafeInteger(login.version) && login.version > 0)) throw invalid();
  return payload;
}

export function createSiteLoginKey({ privateJwk } = {}) {
  const privateKey = privateJwk === undefined ? generateKeyPairSync("x25519").privateKey : createPrivateKey({ format: "jwk", key: privateJwk });
  if (privateKey.asymmetricKeyType !== "x25519") throw invalid();
  const publicKey = createPublicKey(privateKey).export({ format: "jwk" }).x;
  const recipient = decode(publicKey, 43);
  return {
    publicKey,
    open(sealed) {
      try {
        const bytes = decode(sealed, 400_000);
        if (bytes.length <= 61 || bytes[0] !== 1) throw invalid();
        const ephemeral = bytes.subarray(1, 33);
        const key = deriveKey(privateKey, publicFromRaw(ephemeral), ephemeral, recipient);
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(33, 45), { authTagLength: 16 });
        decipher.setAAD(INFO);
        decipher.setAuthTag(bytes.subarray(45, 61));
        return validate(JSON.parse(utf8.decode(Buffer.concat([decipher.update(bytes.subarray(61)), decipher.final()]))));
      } catch { throw invalid(); }
    },
  };
}

export function sealSiteLogins(publicKey, payload) {
  const recipient = decode(publicKey, 43);
  const ephemeral = generateKeyPairSync("x25519");
  const raw = decode(ephemeral.publicKey.export({ format: "jwk" }).x, 43);
  const key = deriveKey(ephemeral.privateKey, publicFromRaw(recipient), raw, recipient);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(INFO);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), raw, iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}
