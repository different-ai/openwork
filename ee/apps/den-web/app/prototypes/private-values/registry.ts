import type { CaseDef } from "./case";
import adminToday from "./_cases/admin-today";
import adminEveryoneDial from "./_cases/admin-everyone-dial";
import adminTrustedRoutes from "./_cases/admin-trusted-routes";
import adminTeamOverride from "./_cases/admin-team-override";
import adminLock from "./_cases/admin-lock";
import adminTryRequest from "./_cases/admin-try-request";
import adminMemberInspector from "./_cases/admin-member-inspector";
import adminAudit from "./_cases/admin-audit";
import adminPresets from "./_cases/admin-presets";
import adminAccessRequest from "./_cases/admin-access-request";
import adminAutomations from "./_cases/admin-automations";

export const CASES: CaseDef[] = [
  adminToday,
  adminEveryoneDial,
  adminTrustedRoutes,
  adminTeamOverride,
  adminLock,
  adminTryRequest,
  adminMemberInspector,
  adminAudit,
  adminPresets,
  adminAccessRequest,
  adminAutomations,
];
