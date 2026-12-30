/** @jsxImportSource react */
import { useSyncExternalStore } from "react";
import { useLocation } from "react-router";

import { useOrgRestrictions } from "../domains/cloud/desktop-config-provider";
import { Intro } from "../domains/onboarding/intro/intro";
import { introDirector } from "../domains/onboarding/intro/intro-director";
import { useResolvedDesktopFeature } from "../domains/session/status/use-desktop-feature";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { bootOverlayCanHide, useBootState } from "./boot-state";
import { useControlAction, type OpenworkControlAction } from "./control/control-provider";
import { DEFAULT_SHELL_CONFIG, useShellConfig } from "./shell-config";

const REPLAY: OpenworkControlAction | null = import.meta.env.DEV ? {
  id: "eval.first_launch_intro.play",
  label: "Play the first launch intro",
  description: "Dev-only hook that plays the first launch intro over the current screen.",
  sideEffect: "mutation",
  execute: introDirector.replay,
} : null;

function useIntroAllowed() {
  const { pathname } = useLocation();
  const { config } = useShellConfig();
  const { brandAppName, brandLogoUrl } = useOrgRestrictions();
  const enabled = useResolvedDesktopFeature("firstLaunchIntro") === true;
  const branded = Boolean(brandAppName || brandLogoUrl) || config.appName !== DEFAULT_SHELL_CONFIG.appName;
  const atHome = /^\/(?:$|session$|workspace\/[^/]+\/session$)/.test(pathname);
  return enabled && !branded && atHome && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function FirstLaunchIntro() {
  const { phase, routeReady, startupComposerMounted, detail, message, error } = useBootState();
  const view = useSyncExternalStore(introDirector.subscribe, introDirector.view);
  const allowed = useIntroAllowed();
  useControlAction(REPLAY);

  if (error || view.stage === "done" || (view.stage === "waiting" && !allowed)) return null;
  const appReady = startupComposerMounted || bootOverlayCanHide(phase, routeReady);
  return (
    <PublicPart path="intro" value={{ scene: view.scene }}>
      <Intro view={view} appReady={appReady} status={detail || message} />
    </PublicPart>
  );
}
