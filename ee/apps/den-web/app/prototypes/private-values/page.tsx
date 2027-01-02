import { notFound } from "next/navigation";

import { Gallery } from "./gallery";

export const metadata = { title: "Private values · layered permissions (admin prototype)" };

export default function PrivateValuesPrototypePage() {
  if (process.env.NODE_ENV === "production" && process.env.OPENWORK_DEV_MODE !== "1") {
    notFound();
  }
  return <Gallery />;
}
