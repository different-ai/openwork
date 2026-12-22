# Shared plugin agents

`pluginAgents` · included on Cloud · opt-in on self-hosted · owner: benjaminshafii

This controls registration of shared Markdown agents in the managed v2 engine. It does not install files, create personal agents, or change plugin grants. The plugin page and title fixes are independent.

![The Library shows a shared coordinator's instructions and the Chat action](./plugin-agents.png)

Share a plugin containing one primary agent and one subagent with a test member. Refresh Library as that member. Start Chat from the lead, then check the same lead in the composer agent menu. Ask it to delegate to the worker. The worker should not be a selectable primary agent. Revoke access and refresh; the lead should disappear from the picker and a stale selection must not send under a different agent.

The member's Connect catalog determines availability. Only the agent name, description, role and instructions are imported. Workspace model selection and permission rules stay in force. Watch for unavailable-agent errors, missing workers, and refresh latency. Turning this off returns an empty agent catalog on refresh; existing messages and plugin contents are unchanged.
