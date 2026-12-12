# Cloud coding gateway

A one-time setup code grants a task token. The token is scoped to the task's repository and member. Den checks current access on every call and only issues GitHub credentials with repository-scoped read access. Den builds and verifies the approved commit before creating a new branch with the member's GitHub identity.

With `cloudCoding` enabled, `request-push` immediately returns `approved` for a non-agent task tied to a conversation and either a Web worker or a Slack/Workbot run and message. No review payload is staged and no human decision is recorded. The helper then uses the normal push and pull request flow. The commit includes an OpenWork trailer, and the pull request body includes an OpenWork footer.

Agent tasks and tasks without a bound conversation still require manual approval before pushing. Decision routes for signed-in members live under `routes/org/cloud-coding-approvals.ts`. Neither the setup code nor the task token can make a manual approval decision.
