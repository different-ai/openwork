# Daily brief for Desktop and Web

**Alpha.** This example uses trusted React, a separately running HTTP service and a disposable local Den. Leave the default feature settings in place. Use a test organization with `openworkModules` granted to its administrator and test member. Native UI code has the same privileges as the rest of the page.

Start from the repository root with Node 24 and workspace dependencies installed. Use a CLI profile signed in to your **test** Den. The owner or administrator needs a recent sign-in and `agent_permissions.manage`. Record the test organization's ID and a member's **membership ID**. A user ID would return an empty shift.

## Review the release

```sh
cli=packages/cli/bin/openwork.mjs
src=examples/modules/installed
out="$(mktemp -d)"
node "$cli" auth whoami
node "$cli" org list
node "$cli" extensions client "$src" --out "$out/backend.d.ts"
diff "$src/backend.d.ts" "$out/backend.d.ts"
node "$cli" extensions build "$src" --out "$out/brief.json"
node "$cli" extensions review "$out/brief.json" --json
node -p 'require(process.argv[1]).client.code' "$out/brief.json"
```

Read the source, generated code, descriptor and grants. The top-level `digest` approves the whole release. The independent `backend.digest` pins the service descriptor. Keep the same shell for the next steps.

## Bind a loopback service

Use this setup only on the same machine as the disposable Den. The service returns synthetic appointments for one member. Other members see an empty shift. The credential stays between Den and the service.

```sh
printf 'Test organization ID > '
read -r BRIEF_ORG
printf 'Test membership ID > '
read -r BRIEF_MEMBER
printf 'Reviewed descriptor digest > '
read -r descriptor
BRIEF_TOKEN="$(node -p 'crypto.randomUUID()')"
export BRIEF_ORG BRIEF_MEMBER BRIEF_TOKEN
export DEN_EXTENSION_BINDINGS_FILE="$out/bindings.json"
node --input-type=module - "$descriptor" <<'NODE'
import { writeFileSync } from "node:fs"
const { DEN_EXTENSION_BINDINGS_FILE, BRIEF_ORG, BRIEF_TOKEN } = process.env
writeFileSync(DEN_EXTENSION_BINDINGS_FILE, JSON.stringify([{
  organizationId: BRIEF_ORG, extensionId: "daily-brief", binding: "briefs",
  origin: "http://127.0.0.1:8909", token: BRIEF_TOKEN,
  descriptorDigest: process.argv[2], functions: ["readBrief"], reads: ["readBrief"],
  permissions: ["storage.read"], requiredPermissions: []
}]), { mode: 0o600, flag: "wx" })
NODE
PORT=8909 node "$src/service.mjs" &
brief_pid=$!
unset BRIEF_TOKEN
printf 'Den bindings file = %s\n' "$DEN_EXTENSION_BINDINGS_FILE"
```

Start or restart the test Den API with the printed absolute path in `DEN_EXTENSION_BINDINGS_FILE` and migration 0264 applied. Only the service and Den need access to the credential. For a remote deployment, deploy the service behind your own HTTPS origin, protect and rotate the token, and give each replica the same operator policy. The service must enforce its callers' data access. See the [backend contract](../../../packages/module-host/backend/CONTRACT.md).

## Install and verify

```sh
printf 'Reviewed release digest > '
read -r approved
node "$cli" extensions install "$out/brief.json" --org "$BRIEF_ORG" --approve "$approved" --members "$BRIEF_MEMBER" --dry-run
node "$cli" extensions install "$out/brief.json" --org "$BRIEF_ORG" --approve "$approved" --members "$BRIEF_MEMBER"
node "$cli" extensions audience daily-brief --org "$BRIEF_ORG"
node "$cli" extensions list --org "$BRIEF_ORG"
```

Sign in as the chosen member. Run `node "$cli" extensions why daily-brief --org "$BRIEF_ORG"` in that CLI session. Refresh Web or restart a production Desktop build with the organization loader. Select **Daily brief** in the sidebar. Check that **Morning rounds** lists three stops and that **Back to chat** restores the conversation. The public page imports `readBrief` from `openwork:backend`. The host sends a scoped request to Den and Den checks the installation and member on each call.

To test an upgrade, copy the source to a new directory, change the name of the sidebar link and increment the version. Repeat the build, review and installation with a new output file and digest. Omit the audience options on upgrades and rollbacks. Keep the descriptor unchanged for this example. The old link disappears on revalidation. The new link appears after an application restart or refresh.

## Clean up

Use the currently installed release digest. Withdraw the example and stop the local service.

```sh
node "$cli" extensions remove daily-brief --org "$BRIEF_ORG" --approve "$approved"
kill "$brief_pid"
```

Remove the test binding from Den and discard the private temporary directory. Keep the bindings file and service secrets outside every release.
