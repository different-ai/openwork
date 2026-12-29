"use client";

import { PublicPart, type PartProps } from "@openwork/ui/modules";
import type { ReactNode } from "react";
import { type TabItem, UnderlineTabs } from "../../_components/ui/tabs";
import { DASHBOARD_PAGE_CLASS } from "../../_components/ui/dashboard-styles";
import { ItemHeader } from "./item-header";

export function TeamPageFrame({ title, memberCount, backHref, action, testId, children }: {
  title: string;
  memberCount: number;
  backHref: string;
  action?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className={DASHBOARD_PAGE_CLASS} data-testid={testId}>
      <div className="mx-auto max-w-[860px]">
        <PublicPart path="dashboard.members.detail.back" value={{ label: "Teams" }}>
          {({ label }) => (
            <ItemHeader compact back={{ href: backHref, label }} title={title} actions={action}
              state={<span data-testid="team-member-count">{memberCount} {memberCount === 1 ? "member" : "members"}</span>} />
          )}
        </PublicPart>
        {children}
      </div>
    </div>
  );
}

export function TeamSections<T extends PartProps<"dashboard.members.detail.tabs">["selected"]>({ tabs, activeTab, onChange, children }: {
  tabs: readonly TabItem<T>[];
  activeTab: T;
  onChange: (value: T) => void;
  children: ReactNode;
}) {
  return (
    <>
      <PublicPart path="dashboard.members.detail.tabs" value={{ selected: activeTab }}>
        <UnderlineTabs className="mt-6" tabs={tabs} activeTab={activeTab} onChange={onChange} />
      </PublicPart>
      <div className="mt-6">{children}</div>
    </>
  );
}
