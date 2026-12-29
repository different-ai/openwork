/** @jsxImportSource react */
import type { ReactNode } from "react";
import type { Glyph } from "@openwork/ui/modules";

import {
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

type SidebarDestinationProps = {
  active: boolean;
  icon: Glyph;
  label: string;
  labelContent?: ReactNode;
  description?: string;
  onSelect: () => void;
};

export function SidebarDestination({ active, icon: Icon, label, labelContent, description, onSelect }: SidebarDestinationProps) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        type="button"
        isActive={active}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        aria-description={description}
        title={description}
        tooltip={description ?? label}
        className="text-sidebar-foreground/70"
        onClick={onSelect}
      >
        <Icon className="size-4" />
        {labelContent ?? <span>{label}</span>}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
