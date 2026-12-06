# Event-only agent routines

`eventOnlyAgentRoutines` · Cloud only · off by default · owner: benjaminshafii

An owner can give a Cloud agent a dedicated routine for a listener without scheduling a first run. Personal agents must be enabled. To receive events, listeners must also be enabled for the owner.

```sh
openwork agents schedule "Triage" "Review request" --event-only --instructions "Summarize the requested review."
openwork agents routines "Triage"
```

Copy the routine ID from the second command. Use `automation:<routine-id>` to select that exact routine, even on an agent with several routines. For example, after setting `ROUTINE_ID` to the ID:

```sh
openwork listeners create review-request --on webhook:github/pull_request.labeled --filter 'label.name == "review"' --run "automation:$ROUTINE_ID"
openwork listeners events review-request
```

Use the listener's existing GitHub webhook setup. Only signed, matching deliveries are accepted, and a repeated delivery ID does not start a second run. Monitor delivery status and the agent's run history. The routine has no next run, including after pause and resume. Turning the feature off blocks new event-only routines and stops new event-only runs; it does not convert saved routines to timers or change scheduled routines.
