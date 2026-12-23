import assert from "node:assert/strict"
import { test } from "node:test"
import { describeEmailUrlProblem, parseEmailUrl, resolveEmailTransport, smtpTransportOptions, type EmailTransport, type EmailUrlProblem } from "../src/index.js"

test("EMAIL_URL names every supported transport in one value", () => {
  const cases: Array<[string, EmailTransport]> = [
    ["smtp://smtp.example.com", { kind: "smtp", host: "smtp.example.com", port: 587, tls: "starttls" }],
    ["smtp://mailer:s3cret@smtp.example.com:2525", { kind: "smtp", host: "smtp.example.com", port: 2525, tls: "starttls", auth: { user: "mailer", pass: "s3cret" } }],
    ["smtps://mailer:s3cret@smtp.example.com", { kind: "smtp", host: "smtp.example.com", port: 465, tls: "implicit", auth: { user: "mailer", pass: "s3cret" } }],
    ["smtp://relay.internal:25?tls=none", { kind: "smtp", host: "relay.internal", port: 25, tls: "none" }],
    ["smtp://apikey:SG.p%40ss%2Fword%3A@smtp.sendgrid.net/", { kind: "smtp", host: "smtp.sendgrid.net", port: 587, tls: "starttls", auth: { user: "apikey", pass: "SG.p@ss/word:" } }],
    ["smtp://[::1]:1025?tls=none", { kind: "smtp", host: "::1", port: 1025, tls: "none" }],
    ["smtp://openwork-mail.00000000-0000-0000-0000-000000000001.00000000-0000-0000-0000-000000000002:Ab1~cD2.eF3_gH4-iJ5@smtp.azurecomm.net:587", { kind: "smtp", host: "smtp.azurecomm.net", port: 587, tls: "starttls", auth: { user: "openwork-mail.00000000-0000-0000-0000-000000000001.00000000-0000-0000-0000-000000000002", pass: "Ab1~cD2.eF3_gH4-iJ5" } }],
    ["smtp://smtp-relay.gmail.com:587", { kind: "smtp", host: "smtp-relay.gmail.com", port: 587, tls: "starttls" }],
    ["smtps://mailer%40example.com:abcd%20efgh%20ijkl%20mnop@smtp-relay.gmail.com", { kind: "smtp", host: "smtp-relay.gmail.com", port: 465, tls: "implicit", auth: { user: "mailer@example.com", pass: "abcd efgh ijkl mnop" } }],
    ["  ses://us-east-1  ", { kind: "ses", region: "us-east-1" }],
    ["ses://eu-central-1?configurationSet=openwork-transactional", { kind: "ses", region: "eu-central-1", configurationSet: "openwork-transactional" }],
    ["ses://us-gov-west-1", { kind: "ses", region: "us-gov-west-1" }],
  ]
  for (const [url, transport] of cases) {
    assert.deepEqual(parseEmailUrl(url), { ok: true, transport }, url)
  }
})

test("an EMAIL_URL that would be ambiguous or unsafe is refused with a fixed reason", () => {
  const cases: Array<[string, EmailUrlProblem]> = [
    ["not a url", "malformed"],
    ["smtp://smtp.example.com/path", "malformed"],
    ["smtp://smtp.example.com#fragment", "malformed"],
    ["smtp://user:%E0%A4%A@smtp.example.com", "malformed"],
    ["https://smtp.example.com", "unsupported_scheme"],
    ["sendgrid://key@default", "unsupported_scheme"],
    ["smtp://", "missing_host"],
    ["smtps://?tls=none", "missing_host"],
    ["ses://", "invalid_region"],
    ["smtp://smtp.example.com:0", "invalid_port"],
    ["smtp://smtp.example.com?secure=true", "unsupported_option"],
    ["smtp://smtp.example.com?tls=starttls", "unsupported_option"],
    ["smtps://smtp.example.com?tls=none", "unsupported_option"],
    ["smtp://user@smtp.example.com", "credentials_incomplete"],
    ["smtp://:password@smtp.example.com", "credentials_incomplete"],
    ["smtp://user:password@relay.internal:25?tls=none", "credentials_without_tls"],
    ["ses://AKIAEXAMPLE:secret@us-east-1", "credentials_not_allowed"],
    ["ses://email.us-east-1.amazonaws.com", "invalid_region"],
    ["ses://us-east-1:443", "unsupported_option"],
    ["ses://us-east-1?configurationSet=bad%20name", "unsupported_option"],
    ["ses://us-east-1?configurationSet=a&configurationSet=b", "unsupported_option"],
    ["ses://us-east-1?region=us-west-2", "unsupported_option"],
  ]
  for (const [url, problem] of cases) {
    assert.deepEqual(parseEmailUrl(url), { ok: false, problem }, url)
  }
})

test("problem descriptions never repeat the URL, which can hold a password", () => {
  const url = "smtp://user:hunter2-secret@smtp.example.com?secure=yes"
  const parsed = parseEmailUrl(url)
  assert.equal(parsed.ok, false)
  if (parsed.ok) return
  const sentence = describeEmailUrlProblem(parsed.problem)
  for (const leaked of ["hunter2-secret", "user", "smtp.example.com", "secure=yes"]) assert.ok(!sentence.includes(leaked), leaked)
})

test("EMAIL_URL wins over the legacy settings, which keep their exact meaning", () => {
  const legacy = { smtp: { host: "smtp.legacy.example.com", port: 587, user: "legacy", pass: "legacy-pass", secure: false }, resendApiKey: "re_synthetic", devMode: true }
  assert.deepEqual(resolveEmailTransport({ ...legacy, url: "ses://us-west-2" }), { status: "ready", source: "url", transport: { kind: "ses", region: "us-west-2" } })
  assert.deepEqual(resolveEmailTransport({ ...legacy, url: "smtp://user@nowhere.example.com" }), { status: "invalid", problem: "credentials_incomplete" })
  assert.deepEqual(resolveEmailTransport({ ...legacy, url: "   " }), {
    status: "ready", source: "legacy",
    transport: { kind: "smtp", host: "smtp.legacy.example.com", port: 587, tls: "opportunistic", auth: { user: "legacy", pass: "legacy-pass" } },
  })
  assert.deepEqual(resolveEmailTransport({ smtp: { host: "smtp.legacy.example.com", port: 465, secure: true } }), {
    status: "ready", source: "legacy", transport: { kind: "smtp", host: "smtp.legacy.example.com", port: 465, tls: "implicit" },
  })
  assert.deepEqual(resolveEmailTransport({ smtp: { host: " " }, resendApiKey: " re_synthetic " }), { status: "ready", source: "legacy", transport: { kind: "resend", apiKey: "re_synthetic" } })
  assert.deepEqual(resolveEmailTransport({ devMode: true }), { status: "dev" })
  assert.deepEqual(resolveEmailTransport({}), { status: "none" })
})

test("legacy SMTP settings produce the same nodemailer options as before EMAIL_URL existed", () => {
  const resolved = resolveEmailTransport({ smtp: { host: "smtp.legacy.example.com", port: 587, user: "legacy", pass: "legacy-pass", secure: false } })
  assert.equal(resolved.status, "ready")
  if (resolved.status !== "ready" || resolved.transport.kind !== "smtp") return
  const options = smtpTransportOptions(resolved.transport, 10_000)
  assert.deepEqual(options, {
    host: "smtp.legacy.example.com", port: 587, secure: false, requireTLS: false, ignoreTLS: false,
    auth: { user: "legacy", pass: "legacy-pass" }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000,
  })
})

test("each URL form maps to the TLS behavior it promises", () => {
  const tlsOf = (url: string) => {
    const parsed = parseEmailUrl(url)
    if (!parsed.ok || parsed.transport.kind !== "smtp") throw new Error(url)
    const { secure, requireTLS, ignoreTLS } = smtpTransportOptions(parsed.transport, 1)
    return { secure, requireTLS, ignoreTLS }
  }
  assert.deepEqual(tlsOf("smtp://smtp.example.com"), { secure: false, requireTLS: true, ignoreTLS: false })
  assert.deepEqual(tlsOf("smtps://smtp.example.com"), { secure: true, requireTLS: false, ignoreTLS: false })
  assert.deepEqual(tlsOf("smtp://relay.internal?tls=none"), { secure: false, requireTLS: false, ignoreTLS: true })
})
