# Sales Department extension

A lightweight OpenWork extension that turns OpenWork's generic `PageProps.sessions` helper (Cloud chats + Personal Agents) into a natural sales department with four specialists (**Pip**, **Moss**, **Nova**, **Kit**), extension-owned Goals, live status, and Slack channel visibility.

## Build & review

```sh
node packages/cli/bin/openwork.mjs extensions build ./examples/modules/sales-department --out /tmp/sales-department.json --json
node packages/cli/bin/openwork.mjs extensions review /tmp/sales-department.json
```

## Use the same team in Slack

Add your Personal Agents (Pip, Moss, Nova, Kit) to one Slack channel such as `#sales`. Mentions route by `@Name`, `@everyone`, or role relevance; agents can collaborate with `ask_agent` and stay quiet with `[NO_REPLY]` when a message isn't for them.
