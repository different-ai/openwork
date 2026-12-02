# Agent approved actions

Part of `personalAgents`; no flag of its own.

When a person says an agent may do something without asking ("just create the Notion pages"), the agent is created with that action already allowed. They see it on the card before the agent starts.

![Proposal card listing the actions the agent may take without asking](proposal-card.png)

## How an allow is matched

Both `agent.propose` on Desktop and `createPersonalAgent` over MCP take `allow: [{ app, action }]`.

| Case | Result |
|---|---|
| `app` is the exact name of one connector the person can use and is signed in to | The connector is turned on and the tools whose name or title contain every word of `action` are set to Allow. |
| The name matches no connector, or more than one | Nothing changes. |
| `action` names no tool | Nothing is allowed; everything else still asks. |
| A `never` names the same app or tool | The never wins. |

## What an agent never has to ask for

An agent changes its own memory, name and brief with built-in tools that need no approval, in a chat or a routine run.

| Who the agent is working for | Note | Name | Brief |
|---|---|---|---|
| Owner | Saved | Saved | Saved |
| Manager | Saved in chat; waits for the owner in a run | Saved | Waits for the owner |
| Collaborator | Waits for the owner | Refused | Waits for the owner |

Where the agent runs, its tools and its budget still go through the owner.

People rename an agent the same way: right-click it in the sidebar and choose Rename agent. Owners and managers save the new name at once; collaborators see the item disabled with "Owner or manager only". On Desktop the menu is the system menu; the pictures show the web menu.

![Right-click menu on an agent the person owns](rename-menu.png)

![The same item disabled on an agent shared with a collaborator](rename-locked.png)

![Rename dialog with the current name selected](rename-dialog.png)

These come from `apps/app/test-fixtures/agent-rename.html?state=menu|locked|dialog`, served by the app's Vite dev server.

## Receipts in the agent chat

Answered tool requests that follow each other fold into one row. A single answer stays a pill with its app's logo; several show the apps' logos and "Allowed X and N more", which opens to one row per action with its outcome. Allowed and denied are never folded together.

![Two receipts: one action, and three folded into one row](receipts-collapsed.png)

![The folded row opened: each action with its app and outcome](receipts-expanded.png)
