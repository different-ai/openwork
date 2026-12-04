import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { createSiteLoginKey, sealSiteLogins } from "./site-login-seal.mjs";

const login = { name: "crm-login", username: "dana@acme.test", label: "crm-login: password for dana@acme.test", version: 3, value: "fixture-password-not-real-1188" };
const payload = { v: 1, origin: "https://crm.acme.test", sessionId: "conversation-one", expiresAt: 1790000000000, logins: [login] };
const message = { message: "The sealed website logins could not be opened." };

test("the sealed format round trips and a private JWK reproduces the recipient", () => {
  const privateJwk = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
  const key = createSiteLoginKey({ privateJwk });
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(key.publicKey, privateJwk.x);
  const sealed = sealSiteLogins(key.publicKey, payload);
  assert.notEqual(sealSiteLogins(key.publicKey, payload), sealed);
  assert.equal(JSON.stringify(key.open(sealed)) === JSON.stringify(payload), true);
});

test("opening rejects the wrong recipient, a modified tag or ciphertext, truncation, a wrong version, and noncanonical base64url", () => {
  const key = createSiteLoginKey();
  const sealed = sealSiteLogins(key.publicKey, payload);
  assert.throws(() => createSiteLoginKey().open(sealed), message);
  for (const offset of [0, 45, 61]) {
    const changed = Buffer.from(sealed, "base64url");
    changed[offset] ^= 1;
    assert.throws(() => key.open(changed.toString("base64url")), message);
  }
  const bytes = Buffer.from(sealed, "base64url");
  for (const truncated of [bytes.subarray(0, 61), bytes.subarray(0, -1)]) {
    assert.throws(() => key.open(truncated.toString("base64url")), message);
  }
  for (const malformed of [undefined, "*", `${sealed}=`, ` ${sealed}`]) assert.throws(() => key.open(malformed), message);
});

test("opening validates the decrypted JSON shape and length bounds", () => {
  const key = createSiteLoginKey();
  for (const malformed of [null, { ...payload, v: 2 }, { ...payload, logins: [] }, { ...payload, logins: Array(11).fill(login) },
    { ...payload, expiresAt: "tomorrow" }, { ...payload, sessionId: "a".repeat(257) }, { ...payload, extra: 1 },
    { ...payload, logins: [{ ...login, version: 0 }] }, { ...payload, logins: [{ ...login, label: "a".repeat(81) }] },
    { ...payload, logins: [{ ...login, value: "a".repeat(4097) }] }]) {
    assert.throws(() => key.open(sealSiteLogins(key.publicKey, malformed)), message);
  }
});

test("a blob sealed by OpenWork Cloud opens to the payload it sealed", () => {
  // Produced by sealSiteLogins in ee/apps/den-api/src/secrets/site-logins.ts with fictional values.
  const sealed = "AVLrQ-9xDXNYZZE5thA7WGYaC8j8aMHfqgnHxniWhKNzyYdm-oMTifrPXoSWYKKOw1H1fzoa0SxY3L4PrchM0LaM2EzMlozCqrDk7sDz2ta0lDJS88l7vuAti2K_K5WHy70yCD1OJ0IeDAQzqr6fYpgGOPAunBfAkcdZ9dVBGETizDW4Y0Hhd2sPYHMyqkKI6DP_PHZgkxpxdqP0R6P6il9yLGYEAMq8l4xFC64c9YNULKqCBBi5lCjdsmIvoMquQ1Iw-qaiw4aazlPKiYm5kcCaCGjZGXP8ZeTaJHpn-awAOfTJ4UqYivUEPsd_6kHHaj82TWu9CLWZEwR2vbAe-JQqa2_kbnwLvWxaoTBPq5sTws1MtPjitttiaMSsgNk9_6g5CUBxLmQNeGX-kwfF-3D7qIj6esFlZH5pF5H5QfSVmCvIJw";
  const privateJwk = { kty: "OKP", crv: "X25519", d: "cAnKYATTO237vKbGNlP04Jm5-Otg58TbAu2T71rgPkU", x: "PCoUlr1OuC3HE1zyRMAb9vTz2R2hkfxH6XUoTyvxuhU" };
  assert.deepEqual(createSiteLoginKey({ privateJwk }).open(sealed), {
    v: 1,
    sessionId: "ses_fixture",
    origin: "https://crm.acme.test",
    expiresAt: 4102444800000,
    logins: [{ name: "crm-login", username: "marketing@acme.test", label: "crm-login: password for marketing@acme.test", version: 1, value: "fixture-password-not-real-1188" }],
  });
});
