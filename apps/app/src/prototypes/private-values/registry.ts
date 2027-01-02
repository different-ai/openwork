import type { CaseDef } from "./case";
import conceptLayers from "./cases/concept-layers";
import chatFirstUse from "./cases/chat-first-use";
import chatRepeatInChat from "./cases/chat-repeat-in-chat";
import chatRequestSite from "./cases/chat-request-site";
import chatFillPage from "./cases/chat-fill-page";
import chatPasteValue from "./cases/chat-paste-value";
import chatManyValues from "./cases/chat-many-values";
import chatUnlockKey from "./cases/chat-unlock-key";
import chatSealToken from "./cases/chat-seal-token";
import chatNewPlace from "./cases/chat-new-place";
import chatTaskPlan from "./cases/chat-task-plan";
import chatHandsOff from "./cases/chat-hands-off";
import chatWhyAsked from "./cases/chat-why-asked";
import chatSuspicious from "./cases/chat-suspicious";
import chatUnattended from "./cases/chat-unattended";
import chatOrgAlwaysAsk from "./cases/chat-org-always-ask";
import chatOrgBlocked from "./cases/chat-org-blocked";
import chatOrgPreapproved from "./cases/chat-org-preapproved";
import chatOrgCeiling from "./cases/chat-org-ceiling";
import chatMemberStricter from "./cases/chat-member-stricter";
import chatPolicyChanged from "./cases/chat-policy-changed";
import settingsToday from "./cases/settings-today";
import settingsDial from "./cases/settings-dial";
import settingsSecrets from "./cases/settings-secrets";
import settingsLocked from "./cases/settings-locked";
import settingsActivity from "./cases/settings-activity";

export const CASES: CaseDef[] = [
  conceptLayers,
  chatFirstUse,
  chatRepeatInChat,
  chatRequestSite,
  chatFillPage,
  chatPasteValue,
  chatManyValues,
  chatUnlockKey,
  chatSealToken,
  chatNewPlace,
  chatTaskPlan,
  chatHandsOff,
  chatWhyAsked,
  chatSuspicious,
  chatUnattended,
  chatOrgAlwaysAsk,
  chatOrgBlocked,
  chatOrgPreapproved,
  chatOrgCeiling,
  chatMemberStricter,
  chatPolicyChanged,
  settingsToday,
  settingsDial,
  settingsSecrets,
  settingsLocked,
  settingsActivity,
];
