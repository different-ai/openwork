# Organization map in OpenCode (`orgGraph`)

- **Feature key:** `orgGraph`
- **Deployments:** cloud, self-hosted
- **Author:** `benjaminshafii`
- **Status:** off by default. Turn it on for one organization in `/admin`.

## What people get

Someone who uses OpenCode with the `opencode-openwork` plugin and is signed in
to OpenWork types `/graph` (or picks **Organization map** from the command
list). The terminal shows their organization as a map: the organization in the
middle, then teams, people, pending invitations, agents, connectors, model
providers, computers and spending limits, with a line wherever two of them are
connected. An agent is linked to its owner, to the people and teams it is
shared with and to the connectors it may use. A connector, a model provider or
a limit is linked to whoever it applies to.

![The organization map in OpenCode](./org-graph.png)

Picking a node dims the rest and opens a card with what it is linked to.

![A team selected, with its card](./org-graph-selected.png)

Both pictures are the real OpenCode terminal (2.4.3) running the built plugin
against a stand-in organization with made-up data.

| Do this | To |
| --- | --- |
| Move the pointer over a node, or click it | See its links and its card |
| `tab`, `shift+tab`, arrow keys | Walk from node to node |
| Scroll, `+`, `-` | Zoom |
| Drag the background | Move the map |
| Drag a node | Pull it somewhere else |
| `1` to `8`, or click a name in the legend | Hide or show one kind |
| `f` | Fit everything on screen |
| `r` | Shuffle the layout |
| `esc` | Clear the selection, then close |

The map refreshes while it is open; something new grows in where it belongs
and the rest stays put. The top right says **Live**, or names the part that
could not be loaded.

## What it shows, and to whom

The map is drawn from what OpenWork already tells the signed-in person, using
their own sign-in. It adds no route and no permission.

| Part | Read from | Who sees it |
| --- | --- | --- |
| Teams, people, invitations | `GET /v1/org` | Every member |
| Agents | `GET /v1/personal-agents`, and `GET /v1/org/personal-agents` for admins | A member sees their own and those shared with them; an admin sees all |
| Connectors | `GET /v1/mcp-connections`, with `scope=manageable` for people who can view connections | A member sees the ones they can use |
| Model providers | `GET /v1/inference-providers?scope=manageable` | People who can view providers |
| Spending limits | `GET /v1/gateway/usage-limit-policies` | People who can view limits |
| Computers | `GET /v1/org/computers` | People who can view computers |

A part the person may not see is left out without a message. The map shows
names, states and who something applies to. It never reads what an agent was
told to do, a key, or a message.

## Turning it on and off

- **On:** `/graph` appears in OpenCode within five minutes, or at the next
  start.
- **Off, or the kill switch:** `/graph` disappears the same way. A map that is
  already open shows "The organization map is turned off" at its next refresh.
  Nothing is stored, so there is nothing to clean up.
- **Signed out:** `/graph` is hidden. A map left open says how to sign in.

The check is `features.orgGraph` on `GET /v1/org`, read by the plugin. Because
every route the map reads exists without this feature, the switch decides
whether the map is offered, not whether the data can be read.

## Requirements

OpenCode 2 with terminal plugins and plugin calls. Checked on 2.0.26 and
2.4.3. On an OpenCode without them the plugin works as before and `/graph`
does not exist. The desktop app is not involved.

## What to watch

`/admin` › Features shows who opened the map: the plugin reports one use per
sign-in the first time a map loads. The plugin writes nothing else.

## Where the code is

`packages/opencode-plugin/src/graph/` (what to read, the layout and the
drawing, all tested without a terminal) and `packages/opencode-plugin/src/tui.ts`
(the OpenCode terminal page).
