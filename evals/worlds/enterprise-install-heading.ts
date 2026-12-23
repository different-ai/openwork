import { signIn } from "@openwork/behaviors";
import { personDefaults, type Seed } from "@openwork/env";
import { record, text } from "./org-invite.ts";

export const enterpriseInstallerVersion = "0.18.0";

export async function enterpriseInstallHeading(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires its own single-organization Den.");
  const owner = personDefaults("install-owner", { name: "Test owner" }, crypto.randomUUID());
  const code = crypto.randomUUID();
  const den = await seed.den({ provision: false, env: {
    DEN_ORG_MODE: "single_org",
    DEN_SINGLE_ORG_NAME: "Test workspace",
    DEN_SINGLE_ORG_SLUG: "install-test",
    DEN_SINGLE_ORG_OWNER_EMAILS: owner.email,
    DEN_INITIAL_ADMIN_BOOTSTRAP_CODE: code,
    OPENWORK_INSTALLER_RELEASE_TAG: `v${enterpriseInstallerVersion}`,
    DEN_DESKTOP_RELEASES_MODE: "static",
  } });
  const grant = await seed.api(den.admin, "/v1/auth/bootstrap/verify", {
    method: "POST", body: JSON.stringify({ email: owner.email, code }),
  });
  if (!grant.response.ok) throw new Error(`Bootstrap verification failed: HTTP ${grant.response.status}`);
  const signup = await seed.api(den.admin, "/api/auth/sign-up/email", {
    method: "POST", body: JSON.stringify({ ...owner, bootstrapGrant: text(record(grant.body).grant) }),
  });
  if (!signup.response.ok) throw new Error(`Fixture sign-up failed: HTTP ${signup.response.status}`);
  const session = await signIn(den.ref, owner);
  const install = await seed.web({ den, signedInAs: session, startPath: "/install", headless: true });
  const settings = await seed.web({ den, signedInAs: session, startPath: "/dashboard/brand-appearance", headless: true });
  const signedOut = await seed.web({ den, startPath: "/install", headless: true });
  return { install, settings, signedOut, session };
}
