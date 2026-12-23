import { getErrorMessage } from "./den-flow";

export function getInstallConfigErrorMessage(payload: unknown, status: number) {
  if (status === 404) {
    return "Open your workspace and choose Download OpenWork. If you don't have access, ask your workspace admin.";
  }

  return getErrorMessage(payload, `Could not load this install link (${status}).`);
}
