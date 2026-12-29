import { moduleDestination } from "@openwork/types/modules";
import { z } from "zod";
import { ApiError } from "./errors.js";

const destinations = z.array(moduleDestination).max(128);

export function resolveModuleDestination(settings: string | undefined, binding: string) {
  try {
    const matches = destinations.parse(JSON.parse(settings ?? "[]")).filter(view => view.binding === binding);
    if (matches.length === 1) return matches[0];
  } catch {
    throw new ApiError(503, "invalid_views", "The list of approved views is unavailable.");
  }
  throw new ApiError(404, "missing_view", "This view is unavailable on this device.");
}
