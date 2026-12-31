import { homedir } from "node:os"
import { join } from "node:path"
import { rmSync, utimesSync, writeFileSync } from "node:fs"
import { ApiError } from "../api.ts"
import { processIo } from "../io.ts"
import { readState, stateDir } from "./host-service.ts"
import { serve } from "./enrolled.ts"

const home = homedir()
const marker = join(stateDir(home), "ready")
const controller = new AbortController()
process.once("SIGTERM", () => controller.abort())
process.once("SIGINT", () => controller.abort())
try {
  const machine = readState(home)
  await serve(processIo(), machine, controller.signal, () => {
    rmSync(marker, { force: true })
    writeFileSync(marker, machine.id, { mode: 0o600, flag: "wx" })
  }, () => utimesSync(marker, new Date(), new Date()))
} catch (error) {
  if (!(error instanceof ApiError && error.status === 401)) process.exitCode = 1
} finally {
  rmSync(marker, { force: true })
}
