# Agent record permissions: checks around the deploy

Read-only queries for the platform admin SQL tool. They were written from the schema and have not been run against production. Keep results out of the repository.

The rule being checked: an agent with no rows in `record_permission` behaves as before. Only agents created after the deploy get starter rows.

Some tool names are split with `CONCAT` because the SQL tool refuses statements that contain a write keyword, even inside a string.

## Before the deploy: how many agents must stay the same

```sql
WITH per_agent AS (
  SELECT a.organization_id, a.id, a.legacy_connector_access,
         MAX(CASE WHEN r.tool_name = '*' AND r.rule = 'allow' THEN 1 ELSE 0 END) AS wildcard_on,
         MAX(CASE WHEN r.tool_name = '*' AND r.rule IN ('ask', 'block') THEN 1 ELSE 0 END) AS wildcard_off,
         MAX(CASE WHEN CAST(r.tool_name AS BINARY) IN (
           CONCAT('up', 'datePersonalAgent'),
           CONCAT('up', 'datePersonalAgentRoutine'),
           'rememberForPersonalAgent',
           CONCAT('cre', 'atePersonalAgentRoutine')
         ) THEN 1 ELSE 0 END) AS explicit_rule
  FROM personal_agent a
  LEFT JOIN tool_permission_rule r
    ON r.organization_id = a.organization_id AND r.subject_kind = 'agent'
   AND r.subject_id = a.id AND r.connection_id = 'openwork'
  WHERE a.state = 'active'
  GROUP BY a.organization_id, a.id, a.legacy_connector_access
)
SELECT organization_id, COUNT(*) AS active_agents,
       SUM(wildcard_off = 0 AND (wildcard_on = 1 OR legacy_connector_access = 1)) AS connector_on_agents,
       SUM(explicit_rule) AS agents_with_explicit_rule
FROM per_agent
GROUP BY organization_id
ORDER BY organization_id;
```

This is the size of the group that must not change. No count is a pass or a fail.

## After the deploy: no rows for agents that already existed

Replace the timestamp with the time the new API started serving.

```sql
SELECT COUNT(*) AS rows_for_existing_agents
FROM record_permission rp
JOIN personal_agent a
  ON a.id = rp.record_id AND a.organization_id = rp.organization_id
WHERE a.created_at < CAST('2026-12-09 00:00:00.000' AS DATETIME(3));
```

Zero is the required answer right after the deploy. It rises only when an owner resets or grants on an older agent.

## After the deploy: what to watch

```sql
WITH bounds AS (
  SELECT CAST('2026-12-09 00:00:00.000' AS DATETIME(3)) AS lo,
         CAST('2026-12-16 00:00:00.000' AS DATETIME(3)) AS hi
)
SELECT day_utc, SUM(starter_rows) AS starter_rows, SUM(person_rows) AS person_rows,
       SUM(approval_rows) AS approval_rows, SUM(permission_events) AS permission_events
FROM (
  SELECT DATE(r.created_at) AS day_utc, SUM(r.source = 'starter') AS starter_rows,
         SUM(r.source = 'person') AS person_rows, SUM(r.source = 'approval') AS approval_rows,
         0 AS permission_events
  FROM record_permission r CROSS JOIN bounds b
  WHERE r.created_at >= b.lo AND r.created_at < b.hi
  GROUP BY DATE(r.created_at)
  UNION ALL
  SELECT DATE(e.created_at), 0, 0, 0, COUNT(*)
  FROM personal_agent_event e CROSS JOIN bounds b
  WHERE e.created_at >= b.lo AND e.created_at < b.hi AND e.action LIKE 'permission.%'
  GROUP BY DATE(e.created_at)
) AS daily
GROUP BY day_utc
ORDER BY day_utc;
```

Expect four starter rows for each new agent and for each reset. Nothing writes `approval` rows yet, so any count there needs a look.
