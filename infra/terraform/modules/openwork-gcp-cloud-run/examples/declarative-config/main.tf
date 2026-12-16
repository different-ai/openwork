# An OpenWork installation whose organization configuration lives in this
# repository. See README.md for DNS, Okta clients and the CI identity.
# Neither OIDC client secret nor the Okta API signing key goes in tfvars.

terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.7"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# Web and api.<web> must share a signed session cookie for model sign-in.
# Keep the gateway on a separate hostname. Use domains you control outside
# disposable tests.
#
# The hostname comes from the address, so with sslip.io create the address
# first: terraform apply -target=google_compute_global_address.gateway
# Publish DNS before the callback step needs HTTPS.
resource "google_compute_global_address" "gateway" {
  name = "${var.name}-den-lb"
}

locals {
  domain_name            = var.domain_name != "" ? var.domain_name : "den-${replace(google_compute_global_address.gateway.address, ".", "-")}.sslip.io"
  ai_gateway_domain_name = var.ai_gateway_domain_name != "" ? var.ai_gateway_domain_name : "ai-${replace(google_compute_global_address.gateway.address, ".", "-")}.sslip.io"
}

module "openwork" {
  source = "../.."

  project_id       = var.project_id
  region           = var.region
  name             = var.name
  openwork_version = var.openwork_version
  den_api_image    = var.den_api_image
  den_web_image    = var.den_web_image
  owner_emails     = var.owner_emails
  org_name         = var.org_name
  org_slug         = var.org_slug
  domain_name      = local.domain_name

  deletion_protection = var.deletion_protection

  # People sign in to the model provider below with company SSO, and their
  # requests go through the AI Gateway.
  ai_gateway_enabled       = true
  ai_gateway_image         = var.ai_gateway_image
  ai_gateway_domain_name   = local.ai_gateway_domain_name
  load_balancer_ip_address = google_compute_global_address.gateway.address

  extra_environment = {
    DEN_FEATURE_SSO_MODEL_SIGN_IN      = "true"
    DEN_BETTER_AUTH_COOKIE_DOMAIN      = local.domain_name
    DEN_BOOTSTRAP_OIDC_ISSUER          = var.okta_origin
    DEN_BOOTSTRAP_OIDC_CLIENT_ID       = var.sso_client_id
    DEN_BOOTSTRAP_OIDC_SUBJECT         = var.owner_subject
    DEN_BOOTSTRAP_ADMIN_EMAILS         = ""
    DEN_AUDIT_SELF_HOSTED_ENABLED      = "true"
    DEN_FEATURE_ADMINISTRATOR_RECOVERY = "false"
  }

  sso_operator_verified_domains    = [var.verified_domain]
  organization_config              = local.organization_config
  organization_config_mode         = var.organization_config_mode
  organization_config_allow_delete = var.organization_config_allow_delete
  config_run_id                    = var.config_run_id

  config_secrets = {
    OPENWORK_IMPORT_OIDC_CLIENT_SECRET = { secret = var.oidc_client_secret_name, version = var.oidc_client_secret_version }
    OPENWORK_IMPORT_SSO_CLIENT_SECRET  = { secret = var.sso_client_secret_name, version = var.sso_client_secret_version }
  }
}

resource "terraform_data" "okta_callbacks" {
  triggers_replace = [module.openwork.config_token, module.openwork.web_url, module.openwork.api_url,
  var.org_slug, var.okta_origin, var.sso_client_id, var.oidc_client_id, filesha256("${path.module}/okta-callbacks.mjs")]
  depends_on = [module.openwork]

  provisioner "local-exec" {
    working_dir = path.module
    command     = "node okta-callbacks.mjs"
    environment = {
      DEN_WEB_URL     = module.openwork.web_url
      DEN_API_URL     = module.openwork.api_url
      DEN_ORG_SLUG    = var.org_slug
      OKTA_ORIGIN     = var.okta_origin
      SSO_CLIENT_ID   = var.sso_client_id
      MODEL_CLIENT_ID = var.oidc_client_id
    }
  }
}

output "web_url" {
  value = module.openwork.web_url
}

output "api_url" {
  value = module.openwork.api_url
}

output "ai_gateway_url" {
  value = module.openwork.ai_gateway_url
}

output "config_digest" {
  value = module.openwork.config_digest
}

output "config_object" {
  value = module.openwork.config_object
}

output "config_job_name" {
  value = module.openwork.config_job_name
}

output "sign_in_redirect_uri" {
  description = "Model redirect registered by the Okta callback step."
  value       = "${module.openwork.api_url}/v1/inference-providers/oauth/callback"
}
