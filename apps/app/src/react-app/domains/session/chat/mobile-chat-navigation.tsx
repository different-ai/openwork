/** @jsxImportSource react */
import { ArrowLeft, Cloud, FileText, MoreHorizontal, TextSearch } from "lucide-react";
import { SidebarMenuButton, SidebarMenuItem, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { t } from "../../../../i18n";

export function MobileChatNavigation({ layoutActive }: { layoutActive?: boolean }) {
  const { openMobile } = useSidebar();
  return (
    <PublicPart path="session.navigation.sidebar" active={layoutActive} value={{ label: "Open sidebar", expanded: openMobile }}>
      {({ label }) => <SidebarTrigger
        data-mobile-chat-navigation
        aria-label={label}
        aria-expanded={openMobile}
        className="ms-[max(0.5rem,env(safe-area-inset-left))] mt-[env(safe-area-inset-top)] size-11 shrink-0 self-start motion-reduce:transition-none"
      />}
    </PublicPart>
  );
}

export type MobileChatActionsProps = {
  layoutActive?: boolean;
  onFind?: () => void;
  onFiles: () => void;
  fileCount: number;
  onSignIn?: () => void;
  onParent?: () => void;
};

export function MobileChatActions(props: MobileChatActionsProps) {
  const { setOpenMobile } = useSidebar();
  const select = (action: () => void) => () => {
    setOpenMobile(false);
    action();
  };
  const parent = props.onParent && select(props.onParent);
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <PublicPart path="session.navigation.actions" active={props.layoutActive} value={{ label: "Chat actions", Icon: MoreHorizontal }}>
          {({ label, Icon }) => <DropdownMenuTrigger render={<SidebarMenuButton />}>
            <Icon />
            <span>{label}</span>
          </DropdownMenuTrigger>}
        </PublicPart>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuGroup>
            {parent ? (
              <PublicPart path="session.navigation.actions.parent" active={props.layoutActive} value={{ label: "Back to parent chat", Icon: ArrowLeft }}>
                {({ label, Icon }) => <DropdownMenuItem onClick={parent}><Icon />{label}</DropdownMenuItem>}
              </PublicPart>
            ) : null}
            {props.onFind ? (
              <PublicPart path="session.navigation.actions.find" active={props.layoutActive} value={{ label: "Find in conversation", Icon: TextSearch, invoke: select(props.onFind) }}>
                {({ label, Icon, invoke }) => <DropdownMenuItem onClick={invoke}><Icon />{label}</DropdownMenuItem>}
              </PublicPart>
            ) : null}
            <PublicPart path="session.navigation.actions.files" active={props.layoutActive} value={{ label: "Files", Icon: FileText, count: props.fileCount, invoke: select(props.onFiles) }}>
              {({ label, Icon, invoke, count }) => <DropdownMenuItem onClick={invoke}><Icon />{label}{count > 0 ? ` (${count})` : ""}</DropdownMenuItem>}
            </PublicPart>
            {props.onSignIn ? <DropdownMenuItem onClick={select(props.onSignIn)}><Cloud />{t("den.signin_button")}</DropdownMenuItem> : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}
