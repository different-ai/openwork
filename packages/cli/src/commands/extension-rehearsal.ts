import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { oneArg, type Context } from "../context.ts"
import { loadExtension, readFixture } from "../extension-source.ts"
import { scenario } from "../extension-rehearsal.ts"
import { CliError } from "../io.ts"
import { emit, table } from "../output.ts"

function verify(context: Context, candidate: object, digest: string) {
  if (import.meta.resolve("#extension-schema") === new URL("../extension-schema.ts", import.meta.url).href) {
    throw new CliError("checkout_required", "Use the source checkout for disposable Den. Omit --mode den to simulate locally.")
  }
  const { PATH, HOME, TMPDIR, SystemRoot, DEN_API_TEST_MYSQL_URL } = context.io.env
  if (DEN_API_TEST_MYSQL_URL) {
    const db = URL.canParse(DEN_API_TEST_MYSQL_URL) ? new URL(DEN_API_TEST_MYSQL_URL) : null
    if (db?.protocol !== "mysql:" || !["127.0.0.1", "[::1]"].includes(db.hostname) || db.search || db.hash || !["", "/"].includes(db.pathname)) {
      throw new CliError("invalid_database", "Use a loopback MySQL test server without a database name or query options.")
    }
  }
  const cwd = fileURLToPath(new URL("../../../../ee/apps/den-api/", import.meta.url))
  const result = spawnSync(process.execPath, ["--conditions=development", "--import", "tsx", "test/api/rehearse-extension.ts"], {
    cwd, env: { PATH, HOME, TMPDIR, SystemRoot, DEN_API_TEST_MYSQL_URL },
    input: JSON.stringify(candidate), stdio: ["pipe", "ignore", "ignore", "pipe"], encoding: "utf8",
  })
  const outcome = result.output?.[3]?.trim()
  if (result.status !== 0 || outcome !== digest) {
    const step = outcome && ["install", "members", "guest", "assistant", "revocation", "recovery", "cleanup"].includes(outcome)
      ? outcome : "setup"
    throw new CliError("rehearsal_failed", "Disposable Den could not verify " + step +
      ". Check the local test database, checkout dependencies and release requirements.", { digest, step })
  }
}

export async function rehearse(context: Context) {
  const { mode = "local", file, dryRun, org, profile } = context.flags
  const source = oneArg(context, "local project or release")
  if (org || profile || !["local", "den"].includes(mode) || /^[a-z][a-z0-9+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) {
    throw new CliError("usage", "Choose a local file or directory and --mode local or den. Rehearsals do not use an account.")
  }
  const { release, digest } = await loadExtension(source)
  const fixture = file ? readFixture(file) : undefined
  const { expected } = scenario(release, fixture)
  const checked = mode === "den" && !dryRun
  if (checked && release.backend) {
    throw new CliError("backend_required", "Disposable Den has no service bindings. Simulate this release locally and verify its backend separately.")
  }
  if (checked) verify(context, { release, digest, fixture }, digest)
  const result = { id: release.id, version: release.version, digest, mode: checked ? "disposable-den" : "simulation", ...expected }
  const yes = (allowed: boolean) => allowed ? "Yes" : "No"
  emit(context.io, context.json, result, [
    checked ? "Verified against disposable Den. The test database has been removed."
      : "Local simulation only. No server checks, account access or writes.",
    release.id + " " + release.version + " · " + digest,
    table(["Identity", "Read first", "Read other", "Edit first"],
      expected.roles.map(row => [row.identity, yes(row.shared), yes(row.private), yes(row.edit)])),
    expected.guest === "disabled" ? "No guest access requested."
      : expected.guest === "app" ? "Guest app with access to the first record and its nested items." : "Read-only access to the entire shared collection.",
    ...(expected.roles[3]?.private ? ["The guest can also read the second record. Check its collection and parent path."] : []),
    expected.assistant === "disabled" ? "No assistant access requested." : "No model granted. The question must be refused.",
    "This checks workspace operations. It does not run extension code, contact a model or change an organization.",
  ].join("\n"))
}
