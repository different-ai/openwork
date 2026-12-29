# Automations without an account

`localAutomations` · cloud and self-hosted · owner: PaulJacome · off by default

Turn this on and people who have not signed in can use Automations. On the **Automations** page, below **Sign in**, they get **Use without an account**.

![Use without an account, below Sign in](local-automations.png)

The Automation is saved on that computer and uses the models and folders already set up there. The local server starts it, and each run is a normal chat in the workspace where it was created.

- It runs only while OpenWork is open. If the computer wakes up less than an hour late, the run starts then. Later than that, it is marked **Missed**.
- **Around my meetings** and Cloud Automations still need an account.
- One Automation never runs twice at the same time. A computer keeps up to 100 Automations, and the last 50 runs of each.
- When the person signs in, these Automations pause and the page says how many are waiting. They continue after signing out. They are not copied to the account.

**Before sign-in.** People without an account have no organization, so only the setting for everyone on the deployment applies.

**Turning it off.** The button and **New Automation** disappear, so nobody can create more. Automations already saved stay on the page and keep running, so people can pause or archive them. If the app cannot reach the deployment, it behaves as if this were off.

To try it, turn it on for everyone on a test deployment, sign out, and create an Automation a few minutes ahead. Watch for runs that stay **Running** and for chats that open in the wrong workspace.

`apps/server/test/local-automations.test.ts` covers the schedule, restarts and signing in. `apps/app/tests/local-automations-page.test.tsx` covers the switch.
