# Agent sidebar activity

Part of `personalAgents`; no flag of its own.

The agent's sidebar says what the agent is doing. The same line is under its name and, while it works or waits for an answer, in the chat title.

![The chat title and the sidebar both say the agent is checking a page](working.png)

## The status line

| What is true | Line |
|---|---|
| An admin paused the agent | Paused by an admin |
| A reply is in progress | The step it is on, worded as in the chat, then how long the reply has taken |
| It is using its browser or computer | What it is doing there |
| A routine is running | Running, then the routine's name |
| A request is waiting for an answer | Waiting for your OK |
| Routines are on | On, then the next run |
| Routines are off | Routines paused |
| It has no routines | Ready |

The switch that turns routines on and off sits in the Routines heading.

## The activity row

One row of two lines, the same height in every state: what the agent was asked and the step it is on, or the last thing it finished.

![Idle: the last finished request](idle.png)

![Working: the request and the step in progress](connector.png)

![Waiting for an answer](waiting.png)

![Paused by an admin](paused.png)

![A new agent with nothing to show yet](empty.png)

## The full view

The row opens Activity in the sidebar. It lists the steps of the reply in progress, with Watch when the agent is in its browser or computer, then earlier requests and routine runs. A request opens to its steps.

![Activity while the agent works](activity.png)

![Activity with nothing in progress](activity-idle.png)

The pictures come from `apps/app/test-fixtures/agent-panel-status.html`, served by the app's Vite dev server. Add `?state=idle|thinking|slack|notion|browser|writing|waiting|routine|off|paused|empty`, `&view=activity` for the full view, or `?play=1` to step through the states.
