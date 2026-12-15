import { expect, test } from "bun:test"

import { commandIntent } from "../src/react-app/domains/session/surface/command-intent"

test.each([
  ["pnpm check", "Running project checks", "Ran project checks"],
  ["bun test tests/private.test.ts", "Running tests", "Ran tests"],
  ["npm run test:unit -- --filter private", "Running unit tests", "Ran unit tests"],
  ["pnpm exec tsc --noEmit", "Checking types", "Checked types"],
  ["npm run build", "Building the project", "Ran a build"],
  ["yarn lint", "Checking code style", "Checked code style"],
  ["git status --short", "Checking repository status", "Checked repository status"],
  ["git diff --cached", "Reviewing staged changes", "Reviewed staged changes"],
  ["git log -5", "Reviewing commit history", "Reviewed commit history"],
  ["ls -la /private", "Listing files", "Listed files"],
  ["find . -name '*.test.ts'", "Finding files", "Found files"],
  ["sed -n '1,40p' /private/notes", "Reading files", "Read files"],
  ["rg 'private search' src | head", "Searching code", "Searched code"],
  ["cd '/private folder' && TOKEN='example value' bun test", "Running tests", "Ran tests"],
])("summarizes %s in both tenses", (command, running, complete) => {
  expect(commandIntent({ command }, true)).toBe(running)
  expect(commandIntent({ command }, false)).toBe(complete)
})

test("prefers a recognized, more specific description over a generic command label", () => {
  expect(commandIntent({ command: "bun test path/to/tests", description: "run the focused tests." }, true)).toBe("Running focused tests")
  expect(commandIntent({ command: "cat package.json", description: "Inspect the package manifest" }, false)).toBe("Inspected the package manifest")
  expect(commandIntent({ command: "rg test src", description: "Search the codebase for tests" }, false)).toBe("Searched for tests")
})

test("does not echo raw commands, arbitrary descriptions, or arguments", () => {
  expect(commandIntent({ command: "rg example-secret", description: "Search code for example-secret" }, false)).toBe("Searched code")
  expect(commandIntent({ command: "curl https://example.org/?token=example-secret", description: "Fetch account details with example-secret" }, false)).toBe("Fetched from the web")
  expect(commandIntent({ command: "grep-like-program /private/file", description: "Ran a command" }, false)).toBeNull()
  expect(commandIntent({ command: "echo 'pnpm check'" }, false)).toBeNull()
})

test("allows the caller to fall back for missing or unrecognized inputs", () => {
  for (const input of [undefined, null, "ls", [], {}, { command: 4 }, { description: {} }, { command: "  " }]) {
    expect(commandIntent(input, true)).toBeNull()
  }
})

test("everyday commands get a plain label instead of the generic one", () => {
  const cases: [string, string, string][] = [
    ["mkdir -p demo/out", "Creating a folder", "Created a folder"],
    ["cat > notes.txt <<'EOF'\nhello\nEOF", "Writing a file", "Wrote a file"],
    ["echo done >> log.txt", "Writing a file", "Wrote a file"],
    ["nl -ba src/menu.ts | sed -n '1,40p'", "Reading files", "Read files"],
    ["python3 - <<'PY'\nprint(1)\nPY", "Running a script", "Ran a script"],
    ["./scripts/build.sh --fast", "Running a script", "Ran a script"],
    ["node --test test/menu.test.mjs", "Running tests", "Ran tests"],
    ["pnpm exec tsx --test test/menu.test.ts", "Running tests", "Ran tests"],
    ["pnpm --dir evals install --frozen-lockfile", "Installing dependencies", "Installed dependencies"],
    ["pnpm world up preview --detach", "Running a project script", "Ran a project script"],
    ["git commit -m 'fix: menu'", "Committing changes", "Committed changes"],
    ["git -C ../other --no-pager push origin main", "Pushing changes", "Pushed changes"],
    ["gh pr checks 12 --watch", "Checking automated checks", "Checked automated checks"],
    ["gh pr create --base dev", "Opening a pull request", "Opened a pull request"],
    ["curl -fsSL https://example.org/data.json", "Fetching from the web", "Fetched from the web"],
    ["sleep 20", "Waiting", "Waited"],
    ["ffmpeg -y -i in.mp4 out.mp4", "Processing media", "Processed media"],
    ["sqlite3 app.db 'select 1'", "Querying a database", "Queried a database"],
    ["df -h .", "Checking the system", "Checked the system"],
  ]
  for (const [command, running, done] of cases) {
    expect(commandIntent({ command }, true)).toBe(running)
    expect(commandIntent({ command }, false)).toBe(done)
  }
})

test("wrappers around a command do not hide what it does", () => {
  for (const command of [
    "set -o pipefail\npnpm test 2>&1 | tail -5",
    "cd apps/app && FORCE_COLOR=0 pnpm test",
    "S=/tmp/scratch; W=/tmp/work; pnpm test",
    "env CI=1 pnpm test",
    "timeout 600 pnpm test",
    "bash -c 'pnpm test'",
    "for name in a b; do pnpm test $name; done",
  ]) expect(commandIntent({ command }, false)).toBe("Ran tests")
  expect(commandIntent({ command: "echo hello" }, false)).toBeNull()
  expect(commandIntent({ command: "unknown-program --flag" }, false)).toBeNull()
})
