import { expect, test } from "vitest";
import { nativeDecision, nativeShellResources } from "../src/computers/native-policy.js";

const auto = (command: string, platform = "linux") =>
  nativeDecision("auto", platform, { command, timeoutMs: 120_000 });

test.each([
  "pwd -P", "/bin/ls -lah", "uname -sr", "/usr/bin/id", "whoami", "echo ready",
  `echo "Build $(echo "$(hostname)") at $(date '+%F %T')"`, "date +%F",
])("Auto admits a fully scanned inspection: %s", command => {
  for (const os of ["linux", "darwin"]) expect(auto(command, os)).toBe("allow");
});

test.each([
  `echo "Build $(hostname) at $(date -s tomorrow)"`, "echo $(hostname new-name)",
  "echo $(echo $(touch marker))", "echo $(cat /etc/passwd)", "echo $(pwd >marker)",
  "echo $(pwd; rm marker)", "echo $(eval pwd)", "echo $(<file)", "echo `hostname`",
  "date +%F 01011200", "echo $(date +%F 01011200)", "ls -l /private", "ls --help",
  "echo >marker", "pwd && echo ok", "pwd | sh", "echo foo &", "echo $HOME",
  "echo $((1+2))", "echo ${x:=value}", "echo *", "echo $(hostname", "echo 'unfinished",
  "echo $( )", "echo $(pwd)\nrm marker", "PATH=/tmp hostname", "eval 'pwd'", "./pwd", "unknown",
])("Auto requires review for unsafe or uncertain input: %s", command => {
  expect(auto(command)).toBe("ask");
});

test("target dialect controls the decision, not the source OS", () => {
  for (const command of ["dir /a", "DIR /B", "cd", "ver"]) expect(auto(command, "win32")).toBe("allow");
  for (const command of ["dir & del file", "dir %TEMP%", "dir \\b", "pwd", "echo $(hostname)"]) {
    expect(auto(command, "win32")).toBe("ask");
  }
  expect(auto("pwd", "unknown")).toBe("ask");
});

test("retain raw consent and every nested resource even for operations Auto would not allow", () => {
  const command = `echo "Build $(echo $(touch marker))" > log`;
  expect(nativeShellResources("linux", command)).toEqual([
    command, "echo $(touch marker)", "touch marker",
  ]);
});
