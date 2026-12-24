import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

export type StripImage = { key: string; name: string; url: string };

const SHOWN = 3;

export function ImageThumbnail({ image, onOpen, className }: { image: StripImage; onOpen: () => void; className?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-haspopup="dialog"
      aria-label={t("chat_media.open", undefined, { name: image.name })}
      title={image.name}
      data-image-thumbnail=""
      className={cn("h-6 w-10 shrink-0 overflow-hidden rounded-md border-border/70 p-0 transition-colors hover:border-foreground/30 motion-reduce:transition-none", className)}
      onClick={(event) => {
        event.currentTarget.focus();
        onOpen();
      }}
    >
      <img src={image.url} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
    </Button>
  );
}

function HiddenCount({ count, className, onOpen }: { count: number; className: string; onOpen: () => void }) {
  if (count < 1) return null;
  return (
    <Button type="button" variant="ghost" size="xs" aria-haspopup="dialog" aria-label={t("chat_media.open_more", undefined, { count })}
      className={cn("h-6 px-1 font-normal text-muted-foreground tabular-nums", className)}
      onClick={(event) => {
        event.currentTarget.focus();
        onOpen();
      }}>
      +{count}
    </Button>
  );
}

export function ImageStrip({ images, onOpen }: { images: StripImage[]; onOpen: (index: number) => void }) {
  if (!images.length) return null;
  const first = Math.max(0, images.length - SHOWN);
  return (
    <span data-image-strip="" className="flex shrink-0 select-none items-center gap-1">
      <HiddenCount count={first} className="max-sm:hidden" onOpen={() => onOpen(first - 1)} />
      <HiddenCount count={images.length - 1} className="sm:hidden" onOpen={() => onOpen(images.length - 2)} />
      {images.slice(first).map((image, index) => (
        <ImageThumbnail key={image.key} image={image} onOpen={() => onOpen(first + index)} className={first + index < images.length - 1 ? "max-sm:hidden" : undefined} />
      ))}
    </span>
  );
}
