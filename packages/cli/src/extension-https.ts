import dns from "node:dns/promises"
import https from "node:https"
import { BlockList, isIP } from "node:net"
import { MAX_EXTENSION_BYTES } from "#extension-schema"
import { CliError } from "./io.ts"

const forbidden = new BlockList()
for (const [base, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) forbidden.addSubnet(base, bits, "ipv4")
forbidden.addAddress("168.63.129.16", "ipv4")
forbidden.addSubnet("2001::", 23, "ipv6")
forbidden.addSubnet("2001:db8::", 32, "ipv6")
forbidden.addSubnet("2002::", 16, "ipv6")
forbidden.addSubnet("3fff::", 20, "ipv6")
const unicast = new BlockList()
unicast.addSubnet("2000::", 3, "ipv6")

function publicAddress({ address, family }: { address: string, family: number }) {
  if (isIP(address) !== family || address.includes("%")) return false
  if (family === 4) return !forbidden.check(address, "ipv4")
  return family === 6 && unicast.check(address, "ipv6") && !forbidden.check(address, "ipv6")
}

function invalid(): never {
  throw new CliError("invalid_extension_origin",
    "Use a public HTTPS release URL without credentials or query, or git+https://host/owner/project.git#<40-hex-commit>:path/to/release.json.")
}

export function releaseURL(source: string) {
  const match = /^(git\+)?https:\/\/([a-z0-9.-]+(?::\d{1,5})?)\/([a-z0-9_.~/\-]+)(?:#([0-9a-f]{40}):([a-z0-9_./\-]+))?$/i.exec(source)
  if (!match || source.length > 2048 || /[\p{Cc}\p{Cf}]/u.test(source)) invalid()
  const [, git, authority, path, commit, file] = match
  if (!authority || !path || Boolean(git) !== Boolean(commit)) invalid()
  for (const part of [path, file]) {
    if (part && part.split("/").some(segment => !segment || segment === "." || segment === "..")) invalid()
  }
  const url = URL.parse("https://" + authority + "/" + path)
  if (!url || !url.hostname.includes(".") || isIP(url.hostname) || url.port === "0" ||
      url.hostname.split(".").some(part => !part || part.startsWith("-") || part.endsWith("-")) ||
      /\.(localhost|local|internal|home|lan|onion|invalid)$/.test(url.hostname)) invalid()
  if (!git) return url
  if (!path.endsWith(".git") || !path.includes("/")) invalid()
  const repository = path.slice(0, -4)
  if (repository.split("/").some(segment => !/^[a-z0-9_-][a-z0-9_.-]*$/i.test(segment))) invalid()
  if (url.hostname === "github.com") {
    if (url.port || repository.split("/").length !== 2) invalid()
    return new URL("https://raw.githubusercontent.com/" + repository + "/" + commit + "/" + file)
  }
  url.pathname = "/" + repository + "/-/raw/" + commit + "/" + file
  return url
}

export async function downloadRelease(source: string): Promise<string> {
  const url = releaseURL(source)
  const signal = AbortSignal.timeout(15_000)
  try {
    const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true })
    const address = addresses[0]
    if (!address || !addresses.every(publicAddress)) invalid()
    signal.throwIfAborted()
    const contents = await new Promise<Buffer>((resolve, reject) => {
      const request = https.get({
        hostname: address.address, servername: url.hostname, port: url.port || 443,
        path: url.pathname, signal, agent: false, rejectUnauthorized: true,
        headers: { host: url.host, accept: "application/json", "accept-encoding": "identity" },
      }, response => {
        const chunks: Buffer[] = []
        let total = 0
        const abort = () => {
          reject(new Error())
          response.destroy()
        }
        response.on("error", reject)
        if (response.statusCode !== 200 || Number(response.headers["content-length"]) > MAX_EXTENSION_BYTES ||
            (response.headers["content-encoding"] ?? "identity") !== "identity") return abort()
        response.on("data", (part: Buffer) => {
          total += part.length
          if (total > MAX_EXTENSION_BYTES) return abort()
          chunks.push(part)
        })
        response.on("end", () => response.complete ? resolve(Buffer.concat(chunks)) : reject(new Error()))
      })
      request.on("error", reject)
    })
    return new TextDecoder("utf-8", { fatal: true }).decode(contents)
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError("extension_unavailable", "Could not retrieve the release. Serve complete UTF-8 JSON up to 1 MiB over HTTPS without redirects or compression.")
  }
}
