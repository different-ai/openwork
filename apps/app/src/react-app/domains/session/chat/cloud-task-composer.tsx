import { lazy, Suspense } from "react";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { SessionDotMatrixLoader } from "../sidebar/session-dot-matrix-loader";
import type { NewTaskComposerProps } from "./new-task-composer";

const Composer = lazy(async () => ({ default: (await import("./new-task-composer")).NewTaskComposer }));

export function CloudTaskComposer(props: NewTaskComposerProps) {
  return <Suspense fallback={
    <PublicPart path="session.newTask.cloud.loading" value={{ label: "Loading composer" }}>
      {({ label }) => <div className="flex h-32 w-full items-center justify-center"><SessionDotMatrixLoader label={label} /></div>}
    </PublicPart>
  }>
    <Composer {...props} />
  </Suspense>;
}
