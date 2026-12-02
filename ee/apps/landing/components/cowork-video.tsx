import { COWORK_VIDEO_ID, coworkVideo } from "../lib/cowork-video";
import { CompareSection } from "./lp-compare";

export function CoworkVideo() {
  return (
    <CompareSection id="video-heading" heading="See it in three minutes">
      <div className="aspect-video w-full overflow-hidden rounded-[20px] bg-[var(--lp-tonal)]">
        <iframe
          className="h-full w-full"
          src={`https://www.youtube-nocookie.com/embed/${COWORK_VIDEO_ID}`}
          title={coworkVideo.title}
          loading="lazy"
          allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      </div>
    </CompareSection>
  );
}
