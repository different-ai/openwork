import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { NewTaskComposerProps } from "./new-task-composer";

const Composer = lazy(async () => ({ default: (await import("./new-task-composer")).NewTaskComposer }));

export function CloudTaskComposer(props: NewTaskComposerProps) {
  return <Suspense fallback={<Skeleton className="h-32 w-full rounded-[18px]" aria-label="Loading composer" />}>
    <Composer {...props} />
  </Suspense>;
}
