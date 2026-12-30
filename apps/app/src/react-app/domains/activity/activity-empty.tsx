/** @jsxImportSource react */
import { useNavigate } from "react-router";
import { Bell } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export function ActivityEmpty({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const navigate = useNavigate();
  const browse = () => {
    onNavigate?.();
    navigate("/extensions");
  };
  return (
    <PublicPart path="activity.empty" value={{ compact }}>
      {({ compact: condensed }) => (
        <Empty variant="ghost" className="gap-4 px-6 py-8 text-wrap" data-activity-empty>
          <EmptyHeader className="gap-1">
            <PublicPart path="activity.empty.mark" value={{ Icon: Bell }}>
              {({ Icon }) => <EmptyMedia className="mb-2 text-muted-foreground/60"><Icon className="size-4" strokeWidth={1.5} /></EmptyMedia>}
            </PublicPart>
            <PublicPart path="activity.empty.heading" value={{ label: t("activity.empty") }}>
              {({ label }) => <EmptyTitle className="text-sm">{label}</EmptyTitle>}
            </PublicPart>
            <PublicPart path="activity.empty.description" value={{ label: t("activity.empty_description") }}>
              {({ label }) => <EmptyDescription className="text-xs leading-4">{label}</EmptyDescription>}
            </PublicPart>
          </EmptyHeader>
          {!condensed ? (
            <PublicPart path="activity.empty.browse" value={{ label: t("activity.browse_library"), invoke: browse }}>
              {({ label, invoke }) => (
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={invoke}>{label}</Button>
                </EmptyContent>
              )}
            </PublicPart>
          ) : null}
        </Empty>
      )}
    </PublicPart>
  );
}
