# The organization's configuration. It has the shape `openwork config pull`
# writes, so an existing installation's export can be pasted here. Children
# such as model groups carry an id that only has to be unique in this file:
# on import they are matched by name.

locals {
  organization_config = {
    areas = {
      members = {
        people = {
          specVersion = 1
          items = [for email in var.owner_emails : {
            name = lower(email)
            spec = { email = lower(email), role = "owner", status = "active", teams = [], managedBy = "manual" }
          }]
        }
        teams = {
          specVersion = 1
          items = [for team in var.teams : {
            key  = team.key
            name = team.name
            spec = { grantsOrganizationAdmin = false, managedBy = "manual" }
          }]
        }
      }

      settings = {
        "auth-security" = {
          specVersion = 1
          items = [{
            name = "Company SSO"
            spec = {
              kind     = "sso-connection"
              protocol = "oidc"
              issuer   = var.okta_origin
              domains  = [var.verified_domain]
              enabled  = true
              saml     = null
              oidc = {
                clientId = var.sso_client_id
                clientSecret = {
                  "$secret" = "settings.auth-security/company-sso/oidc.clientSecret"
                  env       = "OPENWORK_IMPORT_SSO_CLIENT_SECRET"
                }
                scopes                      = ["openid", "email", "profile"]
                skipDiscovery               = true
                authorizationEndpoint       = "${var.okta_origin}/oauth2/v1/authorize"
                tokenEndpoint               = "${var.okta_origin}/oauth2/v1/token"
                jwksEndpoint                = "${var.okta_origin}/oauth2/v1/keys"
                userInfoEndpoint            = "${var.okta_origin}/oauth2/v1/userinfo"
                tokenEndpointAuthentication = "client_secret_basic"
              }
            }
          }]
        }
      }

      "ai-gateway" = {
        providers = {
          specVersion = 1
          items = [{
            name = var.litellm_name
            spec = {
              providerId = "litellm"
              status     = "active"
              settings   = { upstreamBaseUrl = var.litellm_base_url }
              litellm = {
                mode           = "member"
                keySource      = "oidc"
                issueStrategy  = null
                mirrorFallback = null
                oidcIssuer     = var.oidc_issuer
                oidcScope      = var.oidc_scope
              }
              modelIds       = []
              pinnedModelIds = []
              models         = [for model in var.litellm_models : { id = model, modelId = model, name = model }]
              modelGroups = [{
                id          = "all-models"
                name        = "All LiteLLM models"
                description = "Every model on this provider's list."
                status      = "active"
                models      = var.litellm_models
              }]
              credentialSets = [{
                id             = "company-sign-in"
                name           = "Company sign-in"
                credentialMode = "member"
                status         = "active"
                credentialKind = null
                oauthClientId  = var.oidc_client_id
                oauthClientSecret = {
                  "$secret" = "ai-gateway.providers/litellm/company-sign-in.oauthClientSecret"
                  env       = "OPENWORK_IMPORT_OIDC_CLIENT_SECRET"
                }
                oauthTenantId = null
                awsSso        = null
              }]
              access = [{
                id            = "everyone"
                modelGroup    = "all-models"
                credentialSet = "company-sign-in"
                audience      = "organization"
              }]
            }
          }]
        }
      }
    }
  }
}
