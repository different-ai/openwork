# Sandboxes: starter features and data

## What a new sandbox gets

In addition to the model provider and sample connectors, a new sandbox
organization on OpenWork Cloud gets `personalAgents` turned on. Feature change
history records that platform organization override by the admin who created
the sandbox. Shared tool permissions are already available to all Cloud
organizations, including sandboxes; they don't need an override.

The sandbox also starts with:

- Three empty teams: `Engineering`, `Operations`, and `Reviewers`.
- A spending limit named `Starter weekly limit`. It is 20 US dollars per
  member per week and is assigned to the whole organization. It is a soft
  limit: it tracks spending and shows who is over it, and it never refuses a
  model request. A hard limit also refuses requests whose cost cannot be
  measured, which would stop some models from working in a new sandbox.
- A paused `Sample agent` owned by the sandbox creator, with no routine.
  Den creates it only if `personalAgents` is on for the organization. It is
  there to look at. To run it, resume it and give it a routine.

If Agents is off, `openwork agents ...` returns `feature_disabled`. Scoped
`openwork connectors tools ...` remains available to Cloud organization admins,
regardless of whether Agents is on. The starter data gives admins something
to see on their first visit to the dashboard.

## Opt out at creation

Both inputs default to `true` on `POST /v1/admin/sandbox-orgs` and on the
`den_sandbox_create` admin tool:

- Set `demoFeatures: false` to skip turning on Agents.
- Set `starterData: false` to skip creating the teams, limit, and agent.

Den applies the Agents override before it tries to create the starter data.
This does not change existing sandboxes or add a feature flag. To turn Agents
off for one sandbox, open that organization's Features in `/admin`, as you
would for any organization. The default model list is unchanged. See
[how to choose a sandbox's models](../sandbox-model-choice/README.md).

## What to watch

Each step is isolated. Failures do not prevent sandbox creation, and a failed
starter data step does not stop the others. Running the seed again does not
add duplicates.

- `sandbox demo features failed` means the feature override step failed.
- `sandbox starter data failed` means the starter data call failed.
- `sandbox starter step failed` includes the name of the failed data step.

## Try it

1. As a platform admin, create a cloud sandbox with both inputs omitted.
   Check its feature change history, the three empty teams, the assigned
   weekly limit, and the creator's paused agent with no routine.
2. Create another sandbox with both inputs set to `false`. Check that it has
   no starter overrides or starter data.

API coverage: `ee/apps/den-api/test/api/sandbox-starter.api.test.ts` checks
sandbox creation with the defaults and with the opt-outs.
