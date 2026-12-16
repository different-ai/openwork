import { homedir } from "node:os";
import { expect, test } from "vitest";
import { looseFillOnlyProgramIn } from "../src/agent-permission-engine.js";
import { fillOnlyProgramIn } from "../src/fill-only-terminal.js";
import { refuseFillOnlyPrograms } from "../src/opencode-plugins/private-values-terminal.js";

const PROGRAMS = ["bw", "vault-cli", "node", "cat", "python3"];

test("a remembered gh source still permits built-in PR work, never credential commands", () => {
  const blocked = (line: string) => fillOnlyProgramIn(line, ["gh", "vault-cli"]);
  for (const line of ["gh --version", "gh pr view 123", "gh pr checks", "gh pr merge 123 --squash", "gh pr create --title 'Example' --body-file notes.md"]) {
    expect(blocked(line), line).toBeNull();
  }
  for (const line of ["gh auth token", "gh auth status --show-token", "gh alias list", "gh $group view", "gh pr view; gh auth token", "gh pr view $(gh auth token)"]) {
    expect(blocked(line), line).toBe("gh");
  }
  expect(blocked("gh pr view && vault-cli read")).toBe("vault-cli");
  expect(fillOnlyProgramIn("gh pr view", ["gh"], [["gh", "pr", "view"]])).toBe("gh pr view");
});

const RUNS = [
  "bw get password example.com",
  "/opt/homebrew/bin/bw get password example.com",
  "'bw' get password example.com",
  "b\\w get password example.com",
  "C:\\Tools\\bw.exe get password example.com",
  "cd /tmp; vault-cli read prod/db",
  "cd /tmp && vault-cli read prod/db || true",
  "echo start\nvault-cli read prod/db",
  "true | bw get password x | pbcopy",
  "bw get password x &",
  "( bw get password x )",
  "{ bw get password x; }",
  "if bw status; then echo ok; fi",
  "while ! bw status; do sleep 1; done",
  "for item in a b; do bw get password $item; done",
  "case $1 in a) bw get password x;; esac",
  "f() { bw get password x; }; f",
  "TOKEN=$(bw get password x) curl https://example.com",
  "export TOKEN=`bw get password x`",
  "echo \"key: $(bw get password x)\"",
  "echo \"key: `bw get password x`\"",
  "echo ${TOKEN:-$(bw get password x)}",
  "diff <(bw get password x) other.txt",
  "BW_SESSION=abc bw list items",
  "env BW_SESSION=abc bw list items",
  "sudo -u root bw get password x",
  "timeout -s KILL 5 bw get password x",
  "nice -n 10 nohup bw get password x",
  "time -p bw get password x",
  "command bw get password x",
  "exec bw get password x",
  "echo example.com | xargs -n 1 bw get password",
  "find . -name '*.txt' -exec bw get password {} \\;",
  "sh -c 'bw get password example.com'",
  "bash -lc \"bw get password example.com\"",
  "zsh -c 'cd /tmp; bw get password x'",
  "eval 'bw get password x'",
  "eval bw get password x",
  "echo 'bw get password x' | sh",
  "echo bw get password x | bash",
  "echo 'bw get password x' > /tmp/run.sh; sh /tmp/run.sh",
  "bash <<EOF\nbw get password x\nEOF",
  "bash <<'EOF'\nbw get password x\nEOF",
  "tee /tmp/out <<EOF\n$(bw get password x)\nEOF",
  "watch -n 5 'bw get password x'",
  "trap 'bw get password x' EXIT",
  "bw get password x > /tmp/out 2>&1",
  "2>/dev/null bw get password x",
  "bw get \\\n  password x",
  "T=bw; $T get password x",
  "A=b; B=w; $A$B get password x",
  "sh -c \"$CMD\" && echo bw",
];

const INERT = [
  "echo bw",
  "npm test",
  "git status",
  "op read op://v/i/p",
  "less vault-cli.md",
  "ls node_modules/.bin/node",
  "pnpm test -- --reporter dot | tail -5",
  "ruby -e 'x = \"/bin/node\"'",
  "ruby -e 'puts 1; node'",
  "ruby -e \"import os; x='a' ; node = 1\"",
  "ruby -e 'a = [\"x\"]; b = \"$node\"; puts \"/bin/node\"'",
  "git log --grep \"node && cat\"",
  "git commit -m \"fix: cat and node; bw works\"",
  "git commit -m 'run $(bw get password x) by hand'",
  "jq '.[] | node' x.json",
  "rg -n 'cat ' docs",
  "grep -rn \"bw get\" docs",
  "find . -name node -exec echo {} \\;",
  "ruby - <<'EOF'\nimport = 1\n\"/bin/node\"\nnode = 2\nEOF",
  "ruby - <<EOF\nnode = 2\ncat = \"/bin/cat\"\nEOF",
  "echo done # bw get password x",
  "printf '%s\\n' 'bw get password x'",
  "curl -H 'X-Note: bw; cat' https://example.com",
];

test("a program used for a private value is refused wherever the line runs it", () => {
  for (const line of RUNS) expect(fillOnlyProgramIn(line, PROGRAMS), line).toBe(line.includes("vault-cli") ? "vault-cli" : "bw");
});

test("the name of such a program inside quoted text, a here-document or a comment is not a command", () => {
  for (const line of INERT) expect(fillOnlyProgramIn(line, PROGRAMS), line).toBeNull();
});

test("the loose reading refused these inert lines before; the shell's own reading does not", () => {
  const refusedBefore = INERT.filter((line) => looseFillOnlyProgramIn(line, PROGRAMS) !== null);
  expect(refusedBefore).toEqual([
    "ruby -e 'puts 1; node'",
    "ruby -e \"import os; x='a' ; node = 1\"",
    "git log --grep \"node && cat\"",
    "git commit -m \"fix: cat and node; bw works\"",
    "git commit -m 'run $(bw get password x) by hand'",
    "jq '.[] | node' x.json",
    "find . -name node -exec echo {} \\;",
    "ruby - <<'EOF'\nimport = 1\n\"/bin/node\"\nnode = 2\nEOF",
    "ruby - <<EOF\nnode = 2\ncat = \"/bin/cat\"\nEOF",
    "curl -H 'X-Note: bw; cat' https://example.com",
  ]);
});

test("a line this reading cannot follow is read loosely, so nothing it used to refuse is let through", () => {
  for (const line of [
    "echo 'unterminated && bw get password x",
    "$TOOL get password; echo bw",
    "TOOL=$(echo bw); $TOOL get password x",
    "/usr/bin/{bw,true} get password x",
    "bash <<EOF\nbw get password x",
  ]) expect(fillOnlyProgramIn(line, PROGRAMS), line).toBe("bw");
});

test("a general-purpose program named with arguments is refused only with those arguments", () => {
  const home = homedir();
  const commands = [["cat", `${home}/.config/tool/token`], ["node", "-e", "console.log(process.env.TOKEN)"], ["/usr/bin/python3", "scripts/print_token.py", "--plain"]];
  const shown = commands.map((command) => command.join(" "));
  expect(fillOnlyProgramIn(`cat ${home}/.config/tool/token`, [], commands)).toBe(shown[0]);
  expect(fillOnlyProgramIn("cat ~/.config/tool/token", [], commands)).toBe(shown[0]);
  expect(fillOnlyProgramIn("cat $HOME/.config/tool/token | pbcopy", [], commands)).toBe(shown[0]);
  expect(fillOnlyProgramIn(`/bin/cat ${home}/.config/tool/token extra`, [], commands)).toBe(shown[0]);
  expect(fillOnlyProgramIn(`X=$(env LC_ALL=C cat ${home}/.config/tool/token)`, [], commands)).toBe(shown[0]);
  expect(fillOnlyProgramIn("node -e 'console.log(process.env.TOKEN)'", [], commands)).toBe(shown[1]);
  expect(fillOnlyProgramIn("python3 scripts/print_token.py --plain > out.txt", [], commands)).toBe(shown[2]);
  for (const line of [
    "cat README.md",
    "cat package.json | head -5",
    `ls ${home}/.config/tool/token`,
    "node --version",
    "node scripts/build.mjs",
    "node -e 'console.log(1)'",
    "python3 scripts/print_token.py",
    "python3 -c \"print('/bin/node')\"",
    `echo "cat ${home}/.config/tool/token"`,
  ]) expect(fillOnlyProgramIn(line, [], commands), line).toBeNull();
  expect(fillOnlyProgramIn("cat README.md", ["cat"], commands)).toBe("cat");
});

test("the engine refuses the exact command the desktop names, and nothing else of that program", async () => {
  const ask = async () => ({ blocked: true, source: "Everyone", programs: ["bw"], commands: [["cat", "/secrets/token"]] });
  await expect(refuseFillOnlyPrograms("bash", { command: "cat /secrets/token" }, ask)).rejects.toThrow('"cat /secrets/token" was used to get a private value');
  await expect(refuseFillOnlyPrograms("bash", { command: "cat /secrets/token" }, ask)).rejects.toThrow("Settings under Permissions");
  await refuseFillOnlyPrograms("bash", { command: "cat docs/private-values.md" }, ask);
  await refuseFillOnlyPrograms("bash", { command: "cat /secrets/token" }, async () => ({ blocked: false, source: "Everyone", programs: [], commands: [["cat", "/secrets/token"]] }));
});
