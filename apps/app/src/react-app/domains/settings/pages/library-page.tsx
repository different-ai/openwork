/** @jsxImportSource react */
import { useEffect, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { t } from "../../../../i18n";

export function LibraryPage(props: {
  title: string;
  dialog?: boolean;
  onDismiss?: () => void;
  children: ReactNode;
  crumbs?: Array<{ label: string; onClick?: () => void }>;
  icon?: ReactNode;
  subtitle?: string;
  footerNote?: string;
  actions?: ReactNode;
  backDisabled?: boolean;
  onBack: () => void;
  testId?: string;
}) {
  const { backDisabled, onBack } = props;
  useEffect(() => {
    if (props.dialog) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || backDisabled) return;
      onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [backDisabled, onBack, props.dialog]);

  if (props.dialog) {
    return (
      <PublicPart path="library.dialog" value={{ busy: Boolean(backDisabled) }}>
      <Dialog open onOpenChange={(open) => { if (!open && !backDisabled) (props.onDismiss ?? onBack)(); }}>
        <DialogContent aria-describedby={undefined} showCloseButton={!backDisabled} data-testid={props.testId}
          className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
          <div className="flex items-center gap-2 px-5 pt-5 pe-12">
            <PublicPart path="library.dialog.back" value={{ label: t("common.back"), disabled: Boolean(backDisabled) }}>
              {({ label, disabled }) => <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={label} onClick={onBack}><ChevronLeft /></Button>}
            </PublicPart>
            {props.icon}
            <DialogTitle className="truncate text-base">{props.title}</DialogTitle>
          </div>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-5">
            {props.subtitle && <p className="text-sm text-muted-foreground">{props.subtitle}</p>}
            {props.children}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/60 p-4">
            {props.footerNote && <p className="me-auto min-w-0 flex-1 basis-44 text-xs text-muted-foreground">{props.footerNote}</p>}
            {props.actions}
          </div>
        </DialogContent>
      </Dialog>
      </PublicPart>
    );
  }

  return (
    <section
      data-testid={props.testId}
      aria-labelledby="library-page-title"
      className="mx-auto flex w-full min-w-0 max-w-3xl flex-col animate-in fade-in duration-300"
    >
      <nav aria-label={t("extensions.page_breadcrumb")} className="mb-4 flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 w-fit gap-1 px-2 text-muted-foreground"
          aria-label={t("extensions.back_to_library")}
          disabled={props.backDisabled}
          onClick={props.onBack}
        >
          <ChevronLeft size={16} />
          {t("extensions.title")}
        </Button>
        {(props.crumbs ?? []).map((crumb, index) => (
          <span key={`${crumb.label}:${index}`} className="flex min-w-0 items-center gap-1">
            <span aria-hidden="true">/</span>
            {crumb.onClick && !props.backDisabled ? (
              <button type="button" className="truncate rounded px-1 hover:text-dls-text" onClick={crumb.onClick}>
                {crumb.label}
              </button>
            ) : (
              <span className="truncate px-1 text-dls-text" aria-current={index === (props.crumbs?.length ?? 0) - 1 ? "page" : undefined}>
                {crumb.label}
              </span>
            )}
          </span>
        ))}
      </nav>
      <div className="flex items-center gap-3">
        {props.icon ? (
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-surface text-dls-secondary">
            {props.icon}
          </div>
        ) : null}
        <div className="min-w-0">
          <h1 id="library-page-title" className="text-xl font-semibold tracking-[-0.01em] text-dls-text">
            {props.title}
          </h1>
          {props.subtitle ? <p className="mt-0.5 text-[13px] text-dls-secondary">{props.subtitle}</p> : null}
        </div>
      </div>
      <div className="mt-6 flex flex-col gap-5">{props.children}</div>
      {props.actions ? (
        <div className="mt-7 flex flex-wrap items-center gap-x-2 gap-y-3 border-t border-dls-border pt-4">
          {props.footerNote ? <p className="me-auto min-w-0 flex-1 basis-56 text-xs text-dls-secondary">{props.footerNote}</p> : <span className="me-auto" />}
          <div className="ms-auto flex min-w-0 max-w-full items-center gap-2">{props.actions}</div>
        </div>
      ) : null}
    </section>
  );
}
