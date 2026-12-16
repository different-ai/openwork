# Organization configuration from the deployment.
#
# The configuration is rendered to one JSON file, stored under its own hash in a
# bucket, and applied by a job that runs the Den API image: the same code,
# environment and secrets as the API, talking to the same database. The job
# needs no API credential and no dashboard step, and apply waits for it, so a
# file the server refuses fails the apply.

variable "organization_config" {
  description = "The organization's configuration, in the shape `openwork config pull` writes: `{ areas = { ... } }`. Null leaves configuration to the dashboard. Write secrets as `{ \"$secret\" = \"<path>\", env = \"OPENWORK_IMPORT_...\" }` and list each variable in config_secrets."
  type        = any
  default     = null
}

variable "organization_config_mode" {
  description = "merge creates and updates what the file holds. mirror also deletes what the file leaves out of the areas it holds, when organization_config_allow_delete is true."
  type        = string
  default     = "merge"
  validation {
    condition     = contains(["merge", "mirror"], var.organization_config_mode)
    error_message = "organization_config_mode is merge or mirror."
  }
}

variable "organization_config_allow_delete" {
  description = "With mirror mode, let the job delete what the file leaves out. When false, a change that would delete something fails the apply and names it."
  type        = bool
  default     = false
}

variable "config_secrets" {
  description = "Secrets the configuration reads: environment variable name => Secret Manager secret and pinned version. Names start with OPENWORK_IMPORT_. Only the Den API and the configuration job receive them. Raise a version to rotate: the job runs again and stores the new value."
  type = map(object({
    secret  = string
    version = string
  }))
  default = {}
  validation {
    condition     = alltrue([for name, ref in var.config_secrets : can(regex("^OPENWORK_IMPORT_[A-Z0-9_]+$", name)) && can(regex("^[1-9][0-9]*$", ref.version))])
    error_message = "config_secrets names start with OPENWORK_IMPORT_ (capitals, digits, underscores), and each version is a number: pin it so a rollout is reproducible."
  }
}

variable "sso_operator_verified_domains" {
  description = "Email domains you vouch for as this installation's operator. An SSO connection for these domains needs no DNS record, and organization_config can turn it on without a person testing it first. Only list domains your identity provider controls."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for domain in var.sso_operator_verified_domains : can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", domain))])
    error_message = "sso_operator_verified_domains are lowercase domain names such as example.com."
  }
}

variable "config_run_id" {
  description = "Changing it deliberately runs the configuration job again with an unchanged file, for example to put back a setting changed in the dashboard."
  type        = string
  default     = "1"
}

locals {
  config_enabled = var.organization_config != null
  config_json    = local.config_enabled ? jsonencode(var.organization_config) : ""
  config_sha     = sha256(local.config_json)
  config_object  = "config/${local.config_sha}.json"
  config_bucket  = "${var.project_id}-${var.name}-config"
  config_job     = "${var.name}-den-config"

  config_secret_refs = { for name, ref in var.config_secrets : name => { secret = ref.secret, version = ref.version } }
  # The server reads a secret from its environment only for names an operator
  # listed, so the list is exactly the variables this module provides.
  config_environment = merge(
    length(var.config_secrets) > 0 ? { DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST = join(",", sort(keys(var.config_secrets))) } : {},
    length(var.sso_operator_verified_domains) > 0 ? { DEN_SSO_OPERATOR_VERIFIED_DOMAINS = join(",", sort(var.sso_operator_verified_domains)) } : {},
  )

  # A new run for a new file, image, secret version or mode; never for an
  # unchanged apply.
  config_token = substr(sha256(join("|", concat(
    [local.den_api_image, local.config_sha, var.organization_config_mode, tostring(var.organization_config_allow_delete), var.config_run_id],
    [for name in sort(keys(var.config_secrets)) : "${name}=${var.config_secrets[name].secret}@${var.config_secrets[name].version}"],
  ))), 0, 12)
}

# Shows the configuration change field by field in the plan: the stored object's
# content is hidden there, and its name is only a hash.
resource "terraform_data" "organization_config" {
  count = local.config_enabled ? 1 : 0
  input = var.organization_config
}

resource "google_storage_bucket" "config" {
  count = local.config_enabled ? 1 : 0

  project                     = var.project_id
  name                        = local.config_bucket
  location                    = var.region
  labels                      = var.labels
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = !var.deletion_protection

  # Earlier files stay readable for a rollback and for the record.
  versioning {
    enabled = true
  }
}

resource "google_storage_bucket_object" "config" {
  count = local.config_enabled ? 1 : 0

  bucket       = google_storage_bucket.config[0].name
  name         = local.config_object
  content      = local.config_json
  content_type = "application/json"
}

resource "google_storage_bucket_iam_member" "config" {
  count = local.config_enabled && var.grant_iam_roles ? 1 : 0

  bucket = google_storage_bucket.config[0].name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${local.service_account_email}"
}

resource "google_secret_manager_secret_iam_member" "config" {
  for_each = var.grant_iam_roles ? var.config_secrets : {}

  project   = var.project_id
  secret_id = each.value.secret
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${local.service_account_email}"
}

resource "google_cloud_run_v2_job" "config" {
  count = local.config_enabled ? 1 : 0

  project             = var.project_id
  name                = local.config_job
  location            = var.region
  deletion_protection = var.deletion_protection
  labels              = var.labels
  # Apply runs it and waits for it to succeed.
  run_execution_token = local.config_token

  template {
    task_count = 1

    template {
      service_account = local.service_account_email
      # Applying the same file twice changes nothing, so one retry is safe.
      max_retries = 1
      timeout     = "900s"

      containers {
        image   = local.den_api_image
        command = ["node"]
        args = concat(
          var.ai_gateway_enabled ? ["--input-type=module", "-e", local.ai_gateway_entrypoint] : [],
          ["/app/ee/apps/den-api/dist/config-blobs/deployment-apply-cli.js", "--file", "/config/${local.config_object}", "--mode", var.organization_config_mode],
          var.organization_config_allow_delete ? ["--allow-delete"] : [],
        )

        resources {
          limits = {
            cpu    = var.den_api.cpu
            memory = var.den_api.memory
          }
        }

        dynamic "env" {
          for_each = local.api_environment_list
          content {
            name  = env.key
            value = env.value
          }
        }

        dynamic "env" {
          for_each = local.api_secret_refs
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value.secret
                version = env.value.version
              }
            }
          }
        }

        volume_mounts {
          name       = "config"
          mount_path = "/config"
        }

        dynamic "volume_mounts" {
          for_each = local.cloud_sql
          content {
            name       = "cloudsql"
            mount_path = "/cloudsql"
          }
        }
      }

      volumes {
        name = "config"
        gcs {
          bucket    = google_storage_bucket.config[0].name
          read_only = true
        }
      }

      dynamic "volumes" {
        for_each = local.cloud_sql
        content {
          name = "cloudsql"
          cloud_sql_instance {
            instances = [volumes.value]
          }
        }
      }

      dynamic "vpc_access" {
        for_each = local.vpc_access
        content {
          egress = var.vpc_egress
          network_interfaces {
            network    = vpc_access.value.network
            subnetwork = vpc_access.value.subnetwork
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition     = !var.organization_config_allow_delete || var.organization_config_mode == "mirror"
      error_message = "organization_config_allow_delete applies to mirror mode only."
    }
    precondition {
      condition     = length(local.config_job) + 1 + length(local.config_token) < 63
      error_message = "Shorten name: the configuration job's run name is limited to 62 characters."
    }
  }

  depends_on = [
    # Migrated schema and the release that will serve this configuration.
    google_cloud_run_v2_service.api,
    google_storage_bucket_object.config,
    google_storage_bucket_iam_member.config,
    google_secret_manager_secret_iam_member.config,
  ]
}

output "config_digest" {
  description = "sha256 of the organization configuration this deployment applied, or null without organization_config."
  value       = local.config_enabled ? "sha256:${local.config_sha}" : null
  depends_on  = [google_cloud_run_v2_job.config]
}

output "config_job_name" {
  description = "Cloud Run job that applies organization_config, or null without it."
  value       = local.config_enabled ? google_cloud_run_v2_job.config[0].name : null
}

output "config_object" {
  description = "Bucket object holding the applied configuration, or null without organization_config."
  value       = local.config_enabled ? "gs://${local.config_bucket}/${local.config_object}" : null
}

output "config_token" {
  description = "Identifies the configuration job's last run: it changes with the file, the image, a secret version, the mode and config_run_id. Null without organization_config."
  value       = local.config_enabled ? local.config_token : null
}
