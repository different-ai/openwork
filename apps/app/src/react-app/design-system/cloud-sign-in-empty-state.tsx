/** @jsxImportSource react */
import type { ReactNode } from "react";
import { PublicPart } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { t } from "@/i18n";

export function CloudSignInEmptyState(props: {
  icon: ReactNode;
  title: string;
  description?: string;
  compact?: boolean;
  disabled?: boolean;
  onSignIn?: () => void;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <div className={props.compact ? "px-4 pt-2 pb-6" : "flex min-h-full w-full items-center justify-center px-6 py-8 sm:px-8"}>
      <Empty variant="ghost" className={props.compact ? "flex-none p-0" : "flex-none"} data-testid={props.testId}>
        <EmptyHeader>
          <EmptyMedia variant="icon">{props.icon}</EmptyMedia>
          <EmptyTitle>{props.title}</EmptyTitle>
          {props.description && <p className="text-pretty text-sm text-muted-foreground">{props.description}</p>}
        </EmptyHeader>
        {props.onSignIn || props.children ? (
          <EmptyContent>
            {props.onSignIn ? <PublicPart path="cloud.signIn.button" value={{ label: t("extensions.sign_up_action"), disabled: Boolean(props.disabled) }}>
              {({ label, disabled }) => <Button disabled={disabled} onClick={props.onSignIn}>{label}</Button>}
            </PublicPart> : null}
            {props.children}
          </EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}
