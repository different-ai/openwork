import type { ReactElement } from "react";
import { useSidebar } from "@/components/ui/sidebar";
import { appLayout, appNavigation } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

type AppFrameProps = {
  section: "workspace" | "settings";
  navigation: ReactElement;
  children: ReactElement;
  active?: boolean;
};

export function AppFrame({ section, navigation, children, active = true }: AppFrameProps) {
  const { isMobile, open, openMobile } = useSidebar();
  const state = { section, mobile: isMobile, navigationOpen: isMobile ? openMobile : open };
  const slots = {
    navigation: (
      <PublicPart path="app.layout.navigation" active={active} required={["content"]}
        value={{ ...state, slots: { content: navigation } }}>
        {appNavigation}
      </PublicPart>
    ),
    main: children,
  };
  return (
    <PublicPart path="app.layout" active={active} required={["navigation", "main"]} value={{ ...state, slots }}>
      {appLayout}
    </PublicPart>
  );
}
