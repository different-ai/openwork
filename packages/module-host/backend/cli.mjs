#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises"
import { describeBackend, reviewDescriptor } from "./contract.mjs"
import { Fault, check } from "../protocol.mjs"
import { parseJSON } from "./wire-json.mjs"

const [command, file, argument, ...extra] = process.argv.slice(2)

async function localJSON(path) {
  const info = await stat(path)
  check(info.isFile() && info.size <= 1048576, "invalid_file")
  const bytes = await readFile(path)
  check(bytes.byteLength <= 1048576, "invalid_file")
  return parseJSON(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))
}

async function review(path) {
  if (/^https?:\/\//i.test(path)) {
    const { remoteBackend } = await import("./transports.mjs")
    return describeBackend(remoteBackend({ origin: path, token: process.env.OPENWORK_BACKEND_TOKEN }))
  }
  return reviewDescriptor(await localJSON(path))
}

try {
  if (!file || extra.length || !["review", "plan", "client"].includes(command) ||
      (command === "review" ? argument !== undefined : !argument)) {
    throw new Fault(400, "usage", "Use review <source>, plan <source> <policy-file> or client <source> <approved-descriptor-digest>. A source is a file or origin.")
  }
  const result = await review(file)
  if (command === "review") {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n")
  } else if (command === "plan") {
    const { reviewInstallation } = await import("./install.mjs")
    const plan = reviewInstallation(result.descriptor, await localJSON(argument))
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n")
  } else {
    check(result.digest === argument, "review_changed", "Review the current backend declaration.")
    const { generateClient } = await import("./generate.mjs")
    process.stdout.write(generateClient(result.descriptor))
  }
} catch (error) {
  console.error(error instanceof Fault ? error.code + " " + error.message : "Could not read the backend descriptor.")
  process.exitCode = 1
}
