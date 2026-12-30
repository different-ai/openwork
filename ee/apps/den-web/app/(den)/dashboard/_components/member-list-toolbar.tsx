"use client";

import { PublicPart } from "@openwork/ui/modules";
import type { ReactNode } from "react";
import { FilterInput } from "./item-list";

export function MemberListToolbar({ collection, value, onChange, action, secondary }: {
  collection: "members" | "teams" | "roles";
  value: string;
  onChange: (value: string) => void;
  action?: ReactNode;
  secondary?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3" data-testid={`${collection}-toolbar`}>
      <PublicPart path="dashboard.members.filter" value={{ collection, filtered: !!value.trim(), placeholder: `Filter ${collection}` }}>
        {({ placeholder }) => <FilterInput className="w-64 max-w-[60%]" placeholder={placeholder} value={value} onChange={onChange} />}
      </PublicPart>
      <div className="flex shrink-0 items-center gap-2">{secondary}{action}</div>
    </div>
  );
}
