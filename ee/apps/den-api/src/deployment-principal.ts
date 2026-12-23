import { AsyncLocalStorage } from "node:async_hooks"

export const configRegistrationActor = new AsyncLocalStorage<string>()

export const DEPLOYMENT_PRINCIPAL_EMAIL = "deployment-config@openwork.invalid"
export const DEPLOYMENT_PRINCIPAL_NAME = "Deployment config"

export function isDeploymentPrincipalEmail(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === DEPLOYMENT_PRINCIPAL_EMAIL
}
