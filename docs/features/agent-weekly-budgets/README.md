# Weekly budgets for agents

`agentWeeklyBudgets` is off by default and exists on cloud deployments only. Owner: `benjaminshafii`. It needs `personalAgents`.

Without it, an agent has a monthly spending limit only. With it, an admin can also cap what an agent may spend in a week, for one agent or for every agent in the organization. An agent at its weekly limit starts no new routine runs until the next week begins.

## What counts

- Only routine runs count: runs on a schedule and runs started with "run now". **Chat with an agent is not counted**, toward the weekly limit or the monthly one.
- A run counts in the week it was created in, at the price recorded on the run. A run whose price is not known adds nothing.
- A week runs from Monday 05:00 UTC to the next Monday 05:00 UTC. This is the same week that spending limits for people use.
- The monthly limit is unchanged and still follows the calendar month in UTC, starting at 00:00 on the 1st. The two periods do not line up: a week can sit across two months.

## What it does

| Call | Body | Meaning |
|---|---|---|
| `PUT /v1/org/personal-agents/:id/budget` | `{ "weeklyBudgetMicros": 20000000 }` | The most this agent may spend each week. `null` removes the admin's weekly limit. |
| `PUT /v1/org/personal-agent-policy` | `{ "weeklyBudgetMicros": 100000000 }` | The most any one agent may spend each week. `null` removes it. |

Amounts are millionths of a US dollar. Both routes already existed; `weeklyBudgetMicros` is a new optional field on each, and the monthly field can be sent alone, as before, or together with it. The per-agent route needs at least one of the two.

The lower of the agent's weekly limit and the organization's applies. There is no weekly limit an owner sets for their own agent; a weekly limit is always an admin's.

With the flag on, reads also show the week:

| Where | New fields |
|---|---|
| `spend` on an agent (`GET /v1/personal-agents`, `GET /v1/personal-agents/:id`, `GET /v1/org/personal-agents`) | `weekMicros`, `weeklyBudgetMicros` (the limit that applies), `adminWeeklyBudgetMicros`, `overWeeklyBudget` |
| `GET /v1/org/personal-agent-policy` | `weeklyBudgetMicros` |

`monthMicros`, `budgetMicros` and `overBudget` mean what they did and are worked out the same way. `overBudget` is about the month only.

From the terminal, in dollars:

```sh
openwork agents budget "Weekly digest" 20 --per week
openwork agents budget "Weekly digest" none --per week
openwork agents budget --all
openwork agents budget --all 100 --per week
```

`--per month` is the default. `agents budget --all` with no amount shows the limits for every agent.

## Rules

- Only an organization admin can set a weekly limit, for one agent or for all. Anyone else gets 403, including the agent's owner and its managers.
- An agent in another organization answers 404 `personal_agent_not_found`, and nothing is written.
- An agent is at its limit once what it spent this week is equal to or more than the limit. A limit of 0 stops every run.
- A run that is refused fails with the message "This agent reached its budget for the week, so it did not run." in the run's error and result, where the monthly refusal shows. The error code is `execution_failed`, the same as for the month. When an agent is over both, the monthly message is the one shown.
- A run that has already started is not stopped when the limit is reached.
- Each change is recorded in the organization's agent activity as `agent.weekly_budget_set` or `organization.weekly_budget_set`, with the amount.

## With the flag off

- Sending `weeklyBudgetMicros` to either route answers 404 `feature_disabled` with a message, and nothing is written, the monthly limit in the same request included. Requests without the field work as before.
- Reads leave out every weekly field.
- A weekly limit stored while the flag was on is kept but ignored: runs start as if it were not there. It applies again when the flag is turned back on.

## Not included

- A Den page or a desktop control. This ships as the API and the CLI commands. The activity list in Den shows a weekly change as a plain recorded line without the amount.
- Counting chat with an agent.
- A weekly limit set by an agent's owner.
- A warning before the limit is reached, or a notice when a run is refused, beyond the failed run itself.
