# Offline checks (mocked Google provider): terraform init && terraform test

mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "123456789012" }
  }
  mock_resource "google_sql_database_instance" {
    defaults = { connection_name = "test-project:us-central1:openwork-den", private_ip_address = "10.10.0.5" }
  }
  mock_resource "google_secret_manager_secret_version" {
    defaults = { version = "1" }
  }
  mock_resource "google_service_account" {
    defaults = { email = "openwork-den-run@test-project.iam.gserviceaccount.com" }
  }
  mock_resource "google_compute_global_address" {
    defaults = { address = "34.120.0.10" }
  }
  mock_resource "google_compute_backend_service" {
    defaults = { id = "projects/test-project/global/backendServices/openwork" }
  }
  mock_resource "google_compute_managed_ssl_certificate" {
    defaults = { id = "projects/test-project/global/sslCertificates/openwork-den" }
  }
}

provider "random" {} # Local-only; mock providers do not support ephemeral resources.

variables {
  project_id       = "test-project"
  openwork_version = "0.0.0-test"
  owner_emails     = ["admin@example.com"]
  image_digests    = { den_api = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", den_web = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }
}

run "no_configuration_by_default" {
  command = apply

  assert {
    condition     = length(google_cloud_run_v2_job.config) == 0 && length(google_storage_bucket.config) == 0
    error_message = "Without organization_config there is no configuration job or bucket."
  }
  assert {
    condition     = output.config_digest == null && output.config_job_name == null
    error_message = "Configuration outputs are null without organization_config."
  }
  assert {
    condition     = !contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name], "DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST")
    error_message = "The server must not read secrets from its environment unless config_secrets names them."
  }
}

run "configuration_is_applied_by_a_job_apply_waits_for" {
  command = apply

  variables {
    organization_config = {
      areas = { members = { teams = { specVersion = 1, items = [{ key = "platform", name = "Platform", spec = { grantsOrganizationAdmin = false } }] } } }
    }
    config_secrets = {
      OPENWORK_IMPORT_OIDC_CLIENT_SECRET = { secret = "idp-client-secret", version = "3" }
    }
  }

  assert {
    condition     = google_cloud_run_v2_job.config[0].run_execution_token != null && google_cloud_run_v2_job.config[0].run_execution_token != ""
    error_message = "Apply must run the configuration job and wait for it."
  }
  assert {
    condition     = google_cloud_run_v2_job.config[0].template[0].template[0].containers[0].image == google_cloud_run_v2_service.api.template[0].containers[0].image
    error_message = "The configuration job must run the same image as the Den API."
  }
  assert {
    condition     = google_cloud_run_v2_job.config[0].template[0].template[0].containers[0].args == tolist(["/app/ee/apps/den-api/dist/config-blobs/deployment-apply-cli.js", "--file", "/config/config/${trimprefix(output.config_digest, "sha256:")}.json", "--mode", "merge"])
    error_message = "The job applies the file stored under its own hash, in merge mode, without deletes."
  }
  assert {
    condition     = google_storage_bucket_object.config[0].name == "config/${trimprefix(output.config_digest, "sha256:")}.json" && google_storage_bucket.config[0].public_access_prevention == "enforced" && google_storage_bucket.config[0].uniform_bucket_level_access
    error_message = "The file is stored under its hash in a private bucket."
  }
  assert {
    condition     = google_cloud_run_v2_job.config[0].template[0].template[0].volumes[0].gcs[0].read_only
    error_message = "The job mounts the configuration read-only."
  }
  assert {
    condition = alltrue([for containers in [google_cloud_run_v2_service.api.template[0].containers[0], google_cloud_run_v2_job.config[0].template[0].template[0].containers[0]] :
      one([for env in containers.env : env.value_source[0].secret_key_ref[0] if env.name == "OPENWORK_IMPORT_OIDC_CLIENT_SECRET"]).version == "3" &&
      one([for env in containers.env : env.value if env.name == "DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST"]) == "OPENWORK_IMPORT_OIDC_CLIENT_SECRET"
    ])
    error_message = "The Den API and the configuration job get each configuration secret at its pinned version, and may read exactly those names."
  }
  assert {
    condition = alltrue([for containers in [google_cloud_run_v2_service.web.template[0].containers[0], google_cloud_run_v2_job.migrate.template[0].template[0].containers[0]] :
      !contains([for env in containers.env : env.name], "OPENWORK_IMPORT_OIDC_CLIENT_SECRET") && !contains([for env in containers.env : env.name], "DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST")
    ])
    error_message = "den-web and the migration job never receive configuration secrets."
  }
  assert {
    condition     = can(regex("^sha256:[a-f0-9]{64}$", output.config_digest)) && output.config_object == "gs://test-project-openwork-config/config/${trimprefix(output.config_digest, "sha256:")}.json"
    error_message = "config_digest and config_object name the applied file by its hash."
  }
}

run "a_rotated_secret_runs_the_job_again" {
  command = apply

  variables {
    organization_config = {
      areas = { members = { teams = { specVersion = 1, items = [{ key = "platform", name = "Platform", spec = { grantsOrganizationAdmin = false } }] } } }
    }
    config_secrets = {
      OPENWORK_IMPORT_OIDC_CLIENT_SECRET = { secret = "idp-client-secret", version = "4" }
    }
  }

  assert {
    condition = google_cloud_run_v2_job.config[0].run_execution_token == substr(sha256(join("|", [
      google_cloud_run_v2_service.api.template[0].containers[0].image, trimprefix(output.config_digest, "sha256:"), "merge", "false", "1",
      "OPENWORK_IMPORT_OIDC_CLIENT_SECRET=idp-client-secret@4",
    ])), 0, 12)
    error_message = "The run token covers the image, the file, the mode and every secret version, so a new secret version runs the job again."
  }
}

run "mirror_mode_deletes_only_when_allowed" {
  command = apply

  variables {
    organization_config              = { areas = { members = { teams = { specVersion = 1, items = [] } } } }
    organization_config_mode         = "mirror"
    organization_config_allow_delete = true
  }

  assert {
    condition     = slice(google_cloud_run_v2_job.config[0].template[0].template[0].containers[0].args, 3, 6) == tolist(["--mode", "mirror", "--allow-delete"])
    error_message = "Deletes are passed to the job only when both mirror mode and allow_delete are set."
  }
}

run "with_the_ai_gateway_the_job_starts_like_the_api" {
  command = apply

  variables {
    organization_config    = { areas = { members = { teams = { specVersion = 1, items = [] } } } }
    ai_gateway_enabled     = true
    ai_gateway_domain_name = "ai.example.com"
    ai_gateway_image       = "us-docker.pkg.dev/test-project/openwork/openwork-inference@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  }

  assert {
    condition     = slice(google_cloud_run_v2_job.config[0].template[0].template[0].containers[0].args, 0, 3) == slice(google_cloud_run_v2_service.api.template[0].containers[0].args, 0, 3)
    error_message = "With the AI Gateway on, the job goes through the same entrypoint as the Den API, which reads the database address the gateway settings accept."
  }
  assert {
    condition     = google_cloud_run_v2_job.config[0].template[0].template[0].containers[0].args[3] == "/app/ee/apps/den-api/dist/config-blobs/deployment-apply-cli.js"
    error_message = "The entrypoint is followed by the configuration command."
  }
}

run "operator_verified_sso_domains_reach_the_api_and_the_job_only" {
  command = apply

  variables {
    organization_config           = { areas = { members = { teams = { specVersion = 1, items = [] } } } }
    sso_operator_verified_domains = ["example.com", "corp.example.com"]
  }

  assert {
    condition = alltrue([for containers in [google_cloud_run_v2_service.api.template[0].containers[0], google_cloud_run_v2_job.config[0].template[0].template[0].containers[0]] :
      one([for env in containers.env : env.value if env.name == "DEN_SSO_OPERATOR_VERIFIED_DOMAINS"]) == "corp.example.com,example.com"
    ])
    error_message = "The Den API and the configuration job know which sign-in domains the operator vouches for."
  }
  assert {
    condition     = !contains([for env in google_cloud_run_v2_service.web.template[0].containers[0].env : env.name], "DEN_SSO_OPERATOR_VERIFIED_DOMAINS")
    error_message = "den-web does not need the operator's domains."
  }
}

run "feature_switches_are_not_mistaken_for_credentials" {
  command = plan

  variables {
    extra_environment = { DEN_FEATURE_ORG_SECRETS = "true" }
  }

  assert {
    condition     = contains([for env in google_cloud_run_v2_service.api.template[0].containers[0].env : env.name], "DEN_FEATURE_ORG_SECRETS")
    error_message = "A feature switch whose name holds the word SECRETS is a switch, not a credential."
  }
}

run "allow_delete_needs_mirror_mode" {
  command = plan

  variables {
    organization_config              = { areas = {} }
    organization_config_allow_delete = true
  }

  expect_failures = [google_cloud_run_v2_job.config]
}

run "secrets_are_named_and_pinned" {
  command = plan

  variables {
    organization_config = { areas = {} }
    config_secrets = {
      OIDC_CLIENT_SECRET                 = { secret = "idp-client-secret", version = "1" }
      OPENWORK_IMPORT_OIDC_CLIENT_SECRET = { secret = "idp-client-secret", version = "latest" }
    }
  }

  expect_failures = [var.config_secrets]
}
