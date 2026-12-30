"use client";

import type { TelemetryDimensionListItem } from "@openwork-ee/telemetry-contracts";
import { PublicPart } from "@openwork/ui/modules";
import { DenSelect } from "../../../_components/ui/select";

const FILTER_INPUT_ID = "analytics-project-filter";

export function ProjectFilter({ options, value, onValueChange }: {
  options: TelemetryDimensionListItem[];
  value: string;
  onValueChange: (value: string) => void;
}) {
  const activeOption = value ? options.find((option) => option.value === value) ?? null : null;

  return (
    <div className="flex flex-wrap items-center gap-3">
      <PublicPart path="dashboard.usage.analytics.project" value={{ label: "Project", filtered: !!value }}>
        {({ label }) => <>
          <label className="text-xs font-medium text-[var(--dls-text-secondary)]" htmlFor={FILTER_INPUT_ID}>{label}</label>
          <DenSelect
            id={FILTER_INPUT_ID}
            aria-label={`${label} analytics filter`}
            size="sm"
            className="w-56 max-w-full"
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
          >
            <option value="">All projects</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </DenSelect>
        </>}
      </PublicPart>
      {activeOption ? (
        <span className="text-[12px] text-[var(--dls-text-secondary)]">
          {activeOption.sessionCount} {activeOption.sessionCount === 1 ? "session" : "sessions"}
        </span>
      ) : null}
    </div>
  );
}
