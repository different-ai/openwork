# Shared meeting notebook

This alpha example runs inside the installed React host. It uses the public `openwork:workspace` hooks for shared notes, presence, permissions and a meeting assistant. There is no extension server or service credential to set up.

## Build offline

Run these commands from the checkout root after installing dependencies.

```sh
cli=packages/cli/bin/openwork.mjs
out="$(mktemp -d)"
pnpm exec tsc --noEmit -p examples/modules/meetings
node "$cli" extensions sdk --out "$out/openwork.d.ts"
diff -u examples/modules/meetings/openwork.d.ts "$out/openwork.d.ts"
node "$cli" extensions build examples/modules/meetings --out "$out/meetings.json"
node "$cli" extensions review "$out/meetings.json" --json
node -p 'require(process.argv[1]).client.code' "$out/meetings.json"
```

## Run with test accounts

Use a test Den instance with its database migrated, the matching Web host and Den Web, and the `openworkModules` grant. See the [installation instructions](../../../packages/docs/extensions/workspaces.mdx). Review the complete release and assign it to two test members. Use independent browser profiles. Keep all data synthetic.

1. The assigned organization administrator opens **Meetings**, creates a meeting and saves a note. **Share meeting** grants the second member editor access by email.
2. The editor opens the same meeting. Both participants see who is present. Edit one note in both profiles, save in one, then keep the other draft separately or cancel it.
3. **Choose model** loads the caller's eligible Gateway routes. **Extract actions** sends meeting data to that model and can incur charges. Both people see the result. **My items** filters it by assignee.
4. To test guest access, use an external test account with a verified email. Create the guest link in the owner profile, then copy it into a third isolated profile. The reader shows the title and notes only. Revoke the link and remove the editor. Both readers should lose access.

Revoking a link prevents further reads. People may already have copied content. Assigning an extension never grants model access. For verification with a synthetic model, run the [Den integration test](../../../ee/apps/den-api/test/api/extension-workspaces.api.test.ts) against a disposable database.

## Files

- [client.tsx](./client.tsx) contributes the sidebar link and page, and opens a workspace by ID.
- [notebook.tsx](./notebook.tsx) handles saved notes, edit conflicts, assigned tasks and the conversation.
- [sharing.tsx](./sharing.tsx) manages member roles and time-limited reader links.
- [openwork.d.ts](./openwork.d.ts) comes from `extensions sdk`. Regenerate it when using a newer SDK.

The client requires the installed extension runtime. A standalone `openwork dev` preview lacks these shared services.
