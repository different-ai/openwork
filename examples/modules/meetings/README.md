# Shared meeting notebook

This alpha example runs inside the installed React host. It uses the public `openwork:workspace` hooks for shared notes, presence, permissions and a meeting assistant. There is no extension server or service credential to set up.

## Try live collaboration

Open the installed notebook as two assigned members. Edit a saved note in one browser. The other shows an editing hint without sending draft text. Save different notes independently, then edit the same revision twice. The second writer can keep a separate copy. Disconnect one browser while a question is running. On return, check the draft and the visible answer. Restrict a source note to remove its derived answer and tasks from the reader's view.

The host handles subscriptions, reauthorization and recovery. See [Real-time updates](../../../packages/docs/extensions/realtime.mdx) and the [local test guide](../../../ee/apps/den-api/realtime/README.md). Use the deterministic test for assistant behavior without a paid model call.

## Member links

Open a meeting and choose **Copy link** for the meeting, a note or an action. The link opens the latest accessible version for a signed-in teammate. It does not invite them. If the owner removes access, reopening the same URL hides the protected content. The page falls back to local navigation on older hosts.

The shared controls are `PageProps.items` and `MemberLink` from `@openwork/ui/modules`. Build targets with `space.reference(row)`. Use `space.recordPath(id)` to locate an accessible record, including nested data.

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
node -p 'require(process.argv[1]).client.guest.code' "$out/meetings.json"
```

## Run with test accounts

Use a test Den instance with its database migrated, the matching Web host and Den Web, and the `openworkModules` grant. See the [installation instructions](../../../packages/docs/extensions/workspaces.mdx). Review the complete release and assign it to two test members. Use independent browser profiles. Keep all data synthetic.

1. The assigned organization administrator opens **Meetings**, creates a meeting and saves a note. In **Share meeting → Manage access**, choose the second member, **Whole meeting** and **Editor**. Choose **Share whole meeting**, confirm, then **Check access**.
2. The editor opens the same meeting. Both participants see who is present. Edit one note in both profiles, save in one, then keep the other draft separately or cancel it.
3. Choose **Ask about this note**, then **Include note** to add another. Review the saved notes and input size. A selected note that changes needs review before sending. **Choose model** lists the caller's eligible Gateway routes. **Ask** sends the selection without previous messages or the member directory. **Extract actions** uses the same selection for eligible editors. **Use whole meeting** restores the broader context. Both model actions can incur charges. **My items** filters saved tasks by assignee.
4. Open **Share meeting → Invite to app**. Choose **External guest**, a verified external test address and a one-day expiry. Leave the defaults private. Give access to just one note with **Edit** and one task with **View**. Choose **Preview guest access**, verify the sponsor and every visible field, then **Create guest link** and **Copy link**. Creating the link sends no email. The host needs current organization admin access, a recent sign-in and permission to share outside the organization.
5. Open the link in a third profile. Sign in as the test guest. They see those two records and the meeting title. Edit the note here and confirm both members see it. The guest gains no organization membership or model access.
6. From the owner's profile, **Change access** to view only, then **Revoke**. The editor disappears, then the app closes. A fourth account should be unable to use a forwarded link.
7. For finer member access, choose **Teammate** and set a different level on each item. This replaces that member's meeting role. The separate **Create guest link** action shares the entire notes collection read-only for seven days.

![Selecting specific items in Meetings](../../../packages/docs/images/extensions/app-access.png)

<img src="../../../packages/docs/images/extensions/guest-app.png" alt="Guest view of only the two shared items" width="310" />

Revoking a link prevents further reads. People may already have copied content. Assigning an extension never grants model access. For verification with a synthetic model, run the [Den integration test](../../../ee/apps/den-api/test/api/extension-workspaces.api.test.ts) and the [app invitation and resource tests](../../../ee/apps/den-api/test/api/extension-app-invites.api.test.ts) against a disposable database.

## Files

- [client.tsx](./client.tsx) contributes the sidebar link and page, and opens a workspace by ID.
- [notebook.tsx](./notebook.tsx) handles saved notes, edit conflicts, assigned tasks and the conversation.
- [sharing.tsx](./sharing.tsx) provides note and action labels to `WorkspaceSharing`. Use it to check a teammate's access, adjust team grants and limit what the shared assistant can read. This file also manages time-limited guest links.
- [app-access.tsx](./app-access.tsx) sets collection defaults and individual item permissions for a guest or teammate.
- [guest.tsx](./guest.tsx) is the separately reviewed React entry for a guest. It reuses [note-body.tsx](./note-body.tsx) and receives only the authorized data and actions.
- [openwork.d.ts](./openwork.d.ts) comes from `extensions sdk`. Regenerate it when using a newer SDK.

The client requires the installed extension runtime. A standalone `openwork dev` preview lacks these shared services.
