# OpenWork state machines

From the repository root, run all default configurations with Node and pnpm:

```sh
pnpm exec node specs/formal/check.mjs
```

The runner uses everystate 0.4.1. Each action's comment in the `.tla` file identifies the code step it models. The non-default configurations are negative controls: run them individually with `pnpm dlx everystate@0.4.1 -config <broken.cfg> <spec.tla>`. A successful negative control reports the documented invariant or liveness violation, not a parse error or an unrelated deadlock.

A pass means every reachable state in that configuration was checked. It does not prove the implementation or cover behavior omitted by the model. The source baseline for the survey was `41de1043ce76429f099782ed00d84442925ea0cd`. For fixes behind a flag, the default model configuration describes the flag-on path; the feature defaults to off in the product.

| Model | Bounds | Generated / distinct states | Negative control |
| --- | --- | ---: | --- |
| [Automation occurrences](automations/) | 1 schedule, 2 occurrences, 2 attempts each | 15,601 / 4,680 | Cancellation overwrites a terminal result |
| [Seat checkout](billing/) | 1 checkout, 2 delivery slots, 1 invitation slot | 1,631,915 / 357,566 | Removing the shared key allows two subscriptions |
| [Workspace sync](desktop/) | 1 lifecycle, 3 attempts, 1 timer | 1,795 / 484 | A retired stream error orphans the replacement |
| [MCP discovery](mcp/) | 6 checks, 1 terminal event, 1 write in flight | 2,136 / 1,018 | Request abort can leave a write pending |
| [Provider OAuth polling](oauth/) | 1 modal, 2 visits, 4 polls | 216 / 101 | A timer tick overlaps the pending poll |
| [Remote commands](remote/) | 1 command, 2 runners, 4 claims, 3 completions | 17,935 / 4,041 | Rejecting the exact completion retry breaks replay |
| [Worker teardown](worker/) | 1 worker, 2 sandboxes, 1 deletion | 23 / 21 | Deleting only the recorded sandbox leaves a replacement behind |

## Follow-ups not fixed here

- Automation lease recovery can requeue a run with cancellation already requested. Whether to suppress execution of the recovered attempt needs separate runner validation; the terminal-status fix does not change retry policy.
- Concurrent checkout deliveries both sent a seat quantity update with prorations requested in the billing test. The loopback fixture cannot establish what Stripe charges, so no billing behavior was changed.

Billing and remote-command negative controls deliberately remove safeguards that the current product already has. They are not confirmed product bugs.
