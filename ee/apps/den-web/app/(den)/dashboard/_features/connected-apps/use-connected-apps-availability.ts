"use client";

import { useQuery } from "@tanstack/react-query";
import { loadConnectedAppsAvailability } from "./connected-apps-data";

export function useConnectedAppsAvailability() {
  return useQuery({
    queryKey: ["connected-apps-availability"],
    queryFn: loadConnectedAppsAvailability,
  });
}
