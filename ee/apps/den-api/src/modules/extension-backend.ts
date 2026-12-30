import { env } from "../env.js"
import { extensionServices } from "./extension-service.js"

export const { backendActions, validateBackend, invokeBackend, providerBinding } = extensionServices(env.extensionBindingsFile)
