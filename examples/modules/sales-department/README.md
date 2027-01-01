# Sales Department extension

Sales Department is a private virtual team inside OpenWork. Channels, direct messages, threads, and goals live in the extension, not in Slack.

## Work with the team

- Use **#general** for team-wide planning, **#research** for account research, **#deals** for pipeline and deal work, and **#outbound** for outreach and follow-ups.
- DM **Pip** for sales coordination, **Moss** for research, **Nova** for outbound, or **Kit** for deal operations.
- Reply in a thread to keep follow-ups with the original message. Use **Goals** to track team objectives separately from conversations.

The extension keeps its conversation history locally. Specialist work runs in private OpenWork Cloud chats through `PageProps.sessions`; prompts sent to a specialist are processed in those Cloud chats. The extension does not link to Slack or Personal Agents.

## Build & review

```sh
node packages/cli/bin/openwork.mjs extensions build ./examples/modules/sales-department --out /tmp/sales-department.json --json
node packages/cli/bin/openwork.mjs extensions review /tmp/sales-department.json
```
