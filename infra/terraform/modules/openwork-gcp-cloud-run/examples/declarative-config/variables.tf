variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "name" {
  type    = string
  default = "openwork"
}

variable "openwork_version" {
  type = string
}

variable "den_api_image" {
  description = "Den API image, pinned by digest."
  type        = string
}

variable "den_web_image" {
  description = "Den web image, pinned by digest."
  type        = string
}

variable "ai_gateway_image" {
  description = "AI Gateway image (openwork-inference), pinned by digest and matching the Den release."
  type        = string
}

variable "domain_name" {
  description = "Dedicated Den web hostname. Point it and api.<hostname> at the reserved address. Empty uses sslip.io for testing."
  type        = string
  default     = ""
}

variable "ai_gateway_domain_name" {
  description = "Hostname for the AI Gateway. Empty uses an sslip.io name on the reserved address."
  type        = string
  default     = ""
}

variable "owner_emails" {
  type = list(string)
  validation {
    condition     = length(var.owner_emails) == 1 && alltrue([for email in var.owner_emails : endswith(lower(email), "@${var.verified_domain}")])
    error_message = "Supply one bootstrap owner in the operator-verified domain."
  }
}

variable "owner_subject" {
  description = "Immutable Okta sub of the first owner, not their email address."
  type        = string
  validation {
    condition     = can(regex("^00u[A-Za-z0-9]{17}$", var.owner_subject))
    error_message = "Use the Okta user ID for the organization's Okta issuer."
  }
}

variable "verified_domain" {
  description = "Email domain whose control the operator has independently verified."
  type        = string
}

variable "org_slug" {
  type    = string
  default = "default"
}

variable "okta_origin" {
  description = "Okta org issuer, e.g. https://example.okta.com without a trailing slash."
  type        = string
  validation {
    condition     = can(regex("^https://[a-z0-9-]+\\.(okta|oktapreview|okta-emea)\\.com$", var.okta_origin))
    error_message = "Use the HTTPS Okta tenant origin, not the admin or custom authorization server URL."
  }
}

variable "sso_client_id" {
  type = string
  validation {
    condition     = var.sso_client_id != var.oidc_client_id
    error_message = "Use separate Okta web apps for organization and model sign-in."
  }
}

variable "sso_client_secret_name" {
  type    = string
  default = "openwork-sso-client-secret"
}

variable "sso_client_secret_version" {
  type = string
}

variable "org_name" {
  type    = string
  default = "Example Co"
}

variable "deletion_protection" {
  description = "Keep true outside a disposable test."
  type        = bool
  default     = true
}

variable "teams" {
  type = list(object({ key = string, name = string }))
  default = [
    { key = "platform", name = "Platform" },
    { key = "data", name = "Data" },
  ]
}

variable "litellm_name" {
  type    = string
  default = "Company LiteLLM"
}

variable "litellm_base_url" {
  description = "The LiteLLM proxy's API address, ending in /v1."
  type        = string
}

variable "litellm_models" {
  description = "Model names the proxy serves."
  type        = list(string)
}

variable "oidc_issuer" {
  description = "Issuer of the identity provider's authorization server, for example https://example.okta.com/oauth2/default."
  type        = string
}

variable "oidc_scope" {
  description = "API scope the proxy accepts."
  type        = string
}

variable "oidc_client_id" {
  description = "Client ID of the app people sign in through."
  type        = string
}

variable "oidc_client_secret_name" {
  description = "Secret Manager secret holding that app's client secret."
  type        = string
  default     = "openwork-oidc-client-secret"
}

variable "oidc_client_secret_version" {
  description = "Pinned version of that secret. Raise it to rotate."
  type        = string
  default     = "1"
}

variable "organization_config_mode" {
  type    = string
  default = "merge"
}

variable "organization_config_allow_delete" {
  type    = bool
  default = false
}

variable "config_run_id" {
  description = "Change it to run the configuration job again with an unchanged file, for example to put back a setting changed in the dashboard."
  type        = string
  default     = "1"
}
