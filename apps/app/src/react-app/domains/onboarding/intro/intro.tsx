/** @jsxImportSource react */
import { PageTitlebarRegion } from "@/components/page";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { introDirector, type IntroView } from "./intro-director";
import type { Scene } from "./messages";

const VERBS = ["work", "chat", "play", "share"] as const;

function readCaptions() {
  const lines = [t("intro.work"), t("intro.chat"), t("intro.play"), t("intro.share")].map((line) => line.split(" "));
  const [first = []] = lines;
  const differsAt = first.findIndex((word, index) => lines.some((line) => line[index] !== word));
  const shared = Math.max(0, differsAt);
  return { opening: first.slice(0, shared).join(" "), endings: lines.map((line) => line.slice(shared).join(" ")) };
}

function Caption({ scene }: { scene: Scene }) {
  const { opening, endings } = readCaptions();
  return (
    <PublicPart path="intro.caption" value={{ scene }}>
      {({ scene: shown }) => {
        const active = VERBS.findIndex((verb) => verb === shown);
        if (active === -1) {
          return <span className="block animate-in fade-in fill-mode-both duration-200 delay-300">{shown === "mark" ? t("welcome.title") : null}</span>;
        }
        return (
          <span className="block animate-in fade-in duration-200">
            <span className="block">{opening}</span>
            <span className="grid">
              {endings.map((ending, index) => (
                <span
                  key={ending}
                  aria-hidden={index !== active}
                  className={cn(
                    "col-start-1 row-start-1 transition-[opacity,translate] ease-out",
                    index === active ? "translate-y-0 opacity-100 duration-200 delay-150" : "opacity-0 duration-150",
                    index < active && "-translate-y-2",
                    index > active && "translate-y-2",
                  )}
                >
                  {ending}
                </span>
              ))}
            </span>
          </span>
        );
      }}
    </PublicPart>
  );
}

export function Intro({ view, appReady, status }: { view: IntroView; appReady: boolean; status: string }) {
  const landing = view.stage === "landing";
  return (
    <div
      data-first-launch-intro={landing ? "landing" : view.scene}
      className={cn("fixed inset-0 z-[1001] select-none transition-opacity duration-200 ease-out", view.drawn ? "opacity-100" : "opacity-0", landing && "pointer-events-none")}
    >
      <div ref={introDirector.attach} tabIndex={-1} aria-hidden="true" className="absolute inset-0 outline-none" />
      <PageTitlebarRegion />
      <div
        ref={view.played && appReady ? introDirector.landWhenAttached : undefined}
        className={cn("pointer-events-none absolute left-[6%] top-[13%] flex max-w-[80%] flex-col gap-3 transition-opacity duration-150", landing && "opacity-0")}
      >
        <p role="status" className="text-[clamp(2rem,4.6vw,4rem)] font-medium leading-[1.06] tracking-[-0.045em] text-foreground">
          <Caption scene={view.scene} />
        </p>
        <p className="h-5 text-sm text-muted-foreground">{view.played && !appReady ? status : null}</p>
      </div>
      <PublicPart path="intro.skip" value={{ label: t("intro.skip"), invoke: introDirector.skip }}>
        {({ label, invoke }) => (
          <Button
            variant="outline"
            className={cn("absolute bottom-6 right-6 bg-background transition-opacity duration-150", landing && "pointer-events-none opacity-0")}
            onClick={invoke}
          >
            {label}
          </Button>
        )}
      </PublicPart>
    </div>
  );
}
