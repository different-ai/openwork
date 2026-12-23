# Enterprise Plan Gating: SSO + Desktop Policies

Status: implemented behind `DEN_PLAN_GATING_ENABLED` (default off)
Owner: growth/enterprise
Related: `docs/desktop-app-policies.md`, `ee/apps/den-api/src/sso.ts`, `ee/apps/den-api/src/routes/org/desktop-policies.ts`

## Goal

Move SSO/SAML and Desktop Policies into an Enterprise plan without breaking any
org that already uses them, and package the offering so it is attractive to
companies (managed deployment, skill development, MCP consulting).

## Packaging

| Plan | Price | Includes |
|---|---|---|
| Free | $0 | Open-source desktop app, BYO keys; Cloud limited to 5 users |
| Team | $10 / user / month | Unlimited users, SSO/SAML, API access, marketplace/plugin management, distributed keys |
| Enterprise | $25 / user / month by card, or an annual contract | Everything in Team, plus: SCIM, Desktop policies & version controls, enforced SSO (`requireSso`), analytics, audit log, managed deployment (self-hosted or hosted by us), custom skill development, MCP consulting, rollout support, custom commercial terms |

The organization-wide **IT-managed updates** switch is available on every plan. It controls who delivers updates on OpenWork Desktop versions that support IT-managed updates. Older desktop versions keep updating themselves. Version pinning remains an Enterprise feature.

SSO/SAML is a Team feature: the `sso` entitlement is granted to the `team` and
`enterprise` tiers. Enforced SSO (`orgControls`) stays Enterprise.

Services (sold with Enterprise, delivered by us):

- **Managed deployment** — we run Den (or guide a self-hosted install), wire up
  the customer's gateway/LiteLLM, IdP, and version pinning.
- **Skill development** — we build org-specific skill plugins and marketplace packs for
  the customer's workflows.
- **MCP consulting** — we connect internal data sources and tools as MCP
  servers, with policy guardrails.

## What gets gated (and what never does)

Principle: **gate management (writes), never delivery (reads) or removal
(deletes).** An org that loses entitlement keeps working; it just can't add or
edit enterprise configuration.

Gated (return HTTP 402 without the entitlement):

- Team or Enterprise: `POST /v1/sso/saml`, `POST /v1/sso/oidc` — register/replace SSO connection
  (`ee/apps/den-api/src/routes/org/sso.ts`)
- Team or Enterprise: `POST /v1/sso/request-domain-verification`, `POST /v1/sso/verify-domain`
- Enterprise: `POST /v1/desktop-policies`, `PATCH /v1/desktop-policies/:id` — create/edit
  policies and assignments (`routes/org/desktop-policies.ts`)
- Enterprise: `PATCH /v1/org` **only when the patch touches** `requireSso` or
  `allowedDesktopVersions` (`routes/org/core.ts` → `orgs.ts:updateOrganizationSettings`)
- Enterprise (`scim`): `POST /v1/scim/token` and SCIM user creation
  (`POST /api/auth/scim/v2/Users`).
- Team or Enterprise (`sso`): automatic sign-up through SSO, and joining by
  signing in with an email on the organization's verified SSO domain
  (`identity-provisioning.ts`). Outside Enterprise these also respect the Free
  plan user limit, like invitations. Invited people can always sign in with SSO.
- `DEN_PLAN_GATING_ENABLED` is a den-api environment variable; den-web only
  reads the resulting `entitlements` from `GET /v1/org`.

Never gated:

- SSO **sign-in** for end users: `/sso/<orgSlug>`, `GET /v1/orgs/sso/resolve`,
  ACS/callback routes. Existing connections keep authenticating users forever.
- `GET /v1/me/desktop-config` — policies already defined keep being delivered
  to and enforced by the desktop app.
- All `GET` endpoints (admins can always see their config).
- All `DELETE` endpoints (`DELETE /v1/sso`, `DELETE /v1/desktop-policies/:id`)
  — downgrading/removing must always be possible.
- SCIM deprovisioning and updates for an already-provisioned connection.

This guarantees zero breakage: nothing that runs today stops running. The only
new friction is on *changing* enterprise config without a plan.

## Plan model

Follow the existing org-metadata pattern (`organization-limits.ts` already
stores `limits`, `requireSso`, `allowedDesktopVersions`, `inference` there).

```ts
// organization.metadata
{
  plan?: {
    tier: "free" | "team" | "enterprise"
    source: "default" | "stripe" | "manual" | "grandfathered"
    grandfatheredAt?: string // ISO date, set by backfill
  }
}
```

New module `ee/apps/den-api/src/entitlements.ts`:

```ts
type EntitlementKey = "sso" | "desktopPolicies" | "desktopVersionPinning" | "requireSso"

function getOrganizationEntitlements(org): Record<EntitlementKey, boolean>
// tier === "enterprise" (any source) => all true; tier === "team" => sso only; otherwise all false.

function requireEntitlement(org, key): void
// throws HTTPException 402 { error: "enterprise_plan_required", feature: key, plan: lowestPlanWith(key) }
```

Reuse the existing 402 pattern from seat gating
(`routes/org/invitations.ts:136-148`, error `seat_subscription_required`).

### Kill switch

`DEN_PLAN_GATING_ENABLED` env var (parsed in `env.ts`). Default **off**:

- Hosted Den: we flip it on after the backfill runs.
- Self-hosted installs: stays off unless the operator opts in, so the
  open-source/ejectable story is unchanged. (The code already lives under
  `/ee` (FSL-1.1-MIT), which is the licensing boundary for these features.)

## Grandfathering (no-breakage migration, CI-applied)

Drizzle data migration
`ee/packages/den-db/drizzle/0023_grandfather_enterprise_plans.sql`, applied
automatically by the existing `den-db-migrate.yml` workflow when it lands on
`dev` — no manual step. It runs exactly once (tracked in
`__drizzle_migrations`) and is idempotent by construction. An org is
grandfathered to `plan: { tier: "enterprise", source: "grandfathered",
grandfatheredAt }` if any of:

1. A row exists in `sso_connection` for the org (any status), or
2. It has any non-default desktop policy, or a default policy whose values
   differ from the catalog defaults, or any `desktop_policy_member` rows, or
3. Org metadata has `requireSso === true` or non-empty `allowedDesktopVersions`.

Orgs already on the enterprise tier (e.g. `source: "manual"`) are left
untouched.

Grandfathered orgs get **full** enterprise entitlements indefinitely — they can
keep editing, not just keep running. They are flagged (`source:
"grandfathered"`) so sales can see them in the admin backoffice and reach out
at renewal time; we never auto-expire them.

Rollout order (each step independently safe):

1. Merge: entitlement code ships dark (`DEN_PLAN_GATING_ENABLED` unset) and CI
   applies the grandfathering migration in the same deploy.
2. Update landing/pricing pages (separate PR).
3. Enable the flag on hosted Den. Do this soon after the merge: orgs that
   first adopt SSO/policies *between* the migration and the flag flip are not
   grandfathered (acceptable — gating only blocks edits, never breaks what
   they configured; ship a follow-up data migration if the gap grows long).
4. Manual plan assignment via the instance admin surface
   (`routes/admin/index.ts`) is how Enterprise is set; see "Plans and billing"
   below.

## UX when gated

- **den-web dashboard** (`dashboard/sso/` and its `auth-security` tab, `dashboard/(admin)/desktop-policies/`,
  org settings requireSso/version toggles): screens stay visible but show a
  plan notice instead of the create/edit actions. People who can manage billing
  get "Upgrade to Enterprise" (→ Billing with Enterprise chosen, returning to the
  screen afterwards) when `capabilities.enterpriseByCard` is true, with "Talk to
  us" (→ `openworklabs.com/enterprise#book`) as the second option; otherwise
  "Talk to us" is the only option. The notices are driven by an `entitlements` object added
  to the existing org payload in `org-dashboard-provider.tsx`. Handle the 402
  defensively as well.
- **Desktop app**: no changes. `DesktopConfigProvider` and restriction notices
  (`restriction-notice-provider.tsx`) keep working for orgs whose policies were
  set while entitled or grandfathered.

## Explaining desktop policies (positioning)

Desktop policies are the "managed desktop controls" pillar of Enterprise.
End-user messaging already exists (`userNotice` per policy in
`packages/types/src/den/desktop-policies.ts` + restriction notice modal); the
marketing story is:

> Admins decide which providers, models, extensions, and app versions employees
> can use. The desktop app enforces it automatically — no MDM scripting.

This is reflected on `/pricing` and `/enterprise` as "Desktop policies &
version controls".

## One place for an organization's plan and users

A platform admin sets an organization's plan in `/admin` › organization ›
**Billing** (`PATCH /v1/admin/organizations/:id/plan`, or the admin MCP tool
`den_update_org_plan`; both call `setOrganizationPlanByAdmin`): Free, Team or
Enterprise, how many users it allows, and for Team and Enterprise an optional
end date. Stored in `organization.metadata.plan` (`tier`, `source`, `seats`,
`endsAt`, `grantedAt`, `grandfatheredAt`); `limits.members` mirrors the number
for one release. On Free the number is stored as `seatsFreeAdditional` above 5.

Complimentary OpenWork Web access is separate from the plan. Platform admins
with `mcp:write` can use `den_set_org_web_access` with `organizationId`,
`enabled` and a required audit `reason` (3–500 characters). This uses the
same transaction as the Billing switch. An ongoing Web subscription blocks
grants. Check `organization.openworkWebAccess` in the result. Revoking the
grant does not cancel Stripe or change member settings. The plan end date
does not revoke this grant; use `enabled: false` to remove it.

One pure rule (`ee/apps/den-api/src/organization-plan.ts`) decides how many
users an organization may have, counting pending invitations, for every way
people join: email invitations, SSO sign-up and verified-domain joins, and
SCIM. No feature flag takes part.

- An active Team seat subscription in Stripe (active or trialing): no limit,
  Stripe bills every user.
- Otherwise a Team or Enterprise plan a platform admin set, or grandfathered:
  its seats, never fewer than 5.
- Otherwise Free: 5 plus any extra free users.

Limits apply only where seat billing gates members (hosted multi-organization
deployments with Stripe seat billing configured). A full Free workspace gets
the 402 Team upgrade; a full plan OpenWork set gets `409 org_limit_reached`
("Your Enterprise plan includes N users… Ask your OpenWork contact to add
seats."), never the Team upgrade. The end date is display only: `/admin` and
the customer Billing page show "Ended <date>", and nothing changes.

## Plans and billing (no feature flags)

There are no billing feature flags: `teamPlan` and `selfServeEnterprise` are
retired keys.

- **Free:** 5 users plus any extra free users a platform admin allows. The
  sixth person gets the 402 Team upgrade.
- **Team:** bought by card in Stripe at $10 per person per month, wherever the
  deployment has Stripe seat billing set up (`STRIPE_SECRET_KEY` and
  `STRIPE_SEAT_PRICE_ID`). Paying sets `plan: { tier: "team", source:
  "stripe" }`; Stripe ending it returns a Stripe-set plan to Free.
- **Enterprise by card:** bought the same way at $25 per person per month
  when `STRIPE_ENTERPRISE_CARD_PRICE_ID` is also set; leave it empty to sell
  Enterprise only as a contract. It uses the same plan subscription as Team
  (one per organization), and paying sets `plan: { tier: "enterprise", source:
  "stripe" }`. The subscription's price decides its plan, so a workspace
  switches between Team and Enterprise in place: `GET /v1/billing/plan/change`
  previews the amount due after existing balances and any new credit. `POST`
  sends back `plan`, `people`, `prorationDate`, `amountDueNow` and `creditAmount`.
  Den rechecks the quote at the same timestamp and refuses changes in amount,
  headcount or billing period, or previews older than five minutes. Zero-seat
  subscriptions and unknown prices (such as custom contracts) cannot switch.
- **Enterprise by contract:** set by a platform admin in `/admin` ›
  organization › Billing (or `den_update_org_plan`): seats and an optional,
  display-only end date. OpenWork invoices it outside OpenWork. Its `manual` or
  `grandfathered` source keeps it apart from card Enterprise: a card
  subscription never lowers it, and only admin-set plans carry a user limit.
- **Contract plan on a workspace that still pays by card:** setting a plan in
  `/admin` does not touch Stripe. The card keeps being charged and no user
  limit applies while it pays, so `/admin` warns before saving; cancel the
  subscription in Stripe.

The 402 `enterprise_plan_required` response names the cheapest plan with the
feature in `plan`. Its message points to `openworklabs.com/pricing` for Team
features, and for Enterprise features when Enterprise is sold by card;
otherwise to `openworklabs.com/enterprise`.

Legacy Enterprise subscriptions, including the $20 rate, keep their existing
Stripe prices. Do not repurpose `STRIPE_ENTERPRISE_PRICE_ID` or migrate these
subscriptions. The new card offer uses a separate, active $25 USD monthly
price. An ongoing `subscription_type: enterprise` subscription or a manual or
grandfathered Enterprise plan blocks card checkout and switching, even if the
workspace also pays for Team. No existing subscription is repriced on rollout.

## Open questions

- Stripe billing sets `plan: { tier: "team", source: "stripe" }` while an
  organization's Team plan (seat) subscription is active, trialing or past due,
  and returns it to Free when it ends. Migration
  `0155_enterprise_plan_subscriptions` applies the same rule once to every
  environment.
- Grandfathered Enterprise organizations without stored seats resolve to the
  Free limit of 5; give each one its seats in `/admin` before it needs them.
