# AWS root for a managed OpenWork deployment. It composes provider-neutral
# building blocks (contract, network, platform, health agent); other clouds
# provide their own root with the same contract inputs and outputs.

terraform {
  required_version = "= 1.16.5"
  # Configured by the runner: customer-owned bucket, S3-native state locking.
  backend "s3" {}
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.69" }
    random  = { source = "hashicorp/random", version = "~> 3.9" }
    archive = { source = "hashicorp/archive", version = "= 2.8.1" }
    http    = { source = "hashicorp/http", version = "~> 3.5" }
  }
}

# ---- Contract inputs (identical on every cloud) ----
variable "deployment_id" { type = string }
variable "domain_name" { type = string }
variable "owner_email" { type = string }
variable "openwork_version" { type = string }
variable "den_api_image" {
  type    = string
  default = ""
}
variable "den_web_image" {
  type    = string
  default = ""
}
variable "control_plane_origin" { type = string }
variable "size" {
  type    = string
  default = "small"
}

# Non-secret revision marker for controlled installer update proofs. Production
# callers leave it empty; it changes task definitions, never database inputs.
variable "tls_task_revision" {
  type    = string
  default = ""
}

# ---- AWS inputs ----
variable "region" { type = string }
variable "account_id" { type = string }
variable "route53_zone_id" { type = string }
variable "network_mode" {
  description = "dedicated: create a VPC and ECS cluster. existing: use the customer's VPC, subnets and (optionally) ECS cluster."
  type        = string
  default     = "dedicated"
  validation {
    condition     = contains(["dedicated", "existing"], var.network_mode)
    error_message = "network_mode must be dedicated or existing."
  }
}
variable "vpc_id" {
  type    = string
  default = ""
}
variable "service_subnet_ids" {
  description = "Existing network: private subnets (with outbound internet) for services and the database."
  type        = list(string)
  default     = []
}
variable "load_balancer_subnet_ids" {
  description = "Existing network: public subnets for the load balancer."
  type        = list(string)
  default     = []
}
variable "ecs_cluster_arn" {
  description = "Existing network: ECS cluster to run in. Empty creates one."
  type        = string
  default     = ""
}
variable "test_disposable" {
  description = "Validation only: allow deleting the database without a final snapshot."
  type        = bool
  default     = false
}

module "contract" {
  source               = "../../contract"
  deployment_id        = var.deployment_id
  domain_name          = var.domain_name
  owner_email          = var.owner_email
  openwork_version     = var.openwork_version
  control_plane_origin = var.control_plane_origin
  size                 = var.size
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { Project = "OpenWork", Deployment = var.deployment_id }
  }
}

locals {
  # Capacity profiles map the neutral size to AWS instance choices.
  profiles = {
    small = {
      database = { instance_class = "db.t4g.micro", allocated_storage_gb = 20, max_allocated_storage = 100 }
      den_api  = { cpu = 1024, memory = 2048, desired_count = 1 }
      den_web  = { cpu = 512, memory = 1024, desired_count = 1 }
    }
  }
  profile = local.profiles[var.size]

  existing = var.network_mode == "existing"
  network = local.existing ? {
    vpc_id             = var.vpc_id
    public_subnet_ids  = var.load_balancer_subnet_ids
    private_subnet_ids = var.service_subnet_ids
    } : {
    vpc_id             = module.network[0].vpc_id
    public_subnet_ids  = module.network[0].public_subnet_ids
    private_subnet_ids = module.network[0].private_subnet_ids
  }

  # Fixed values are merged last: an override can never replace them.
  platform_extra_environment = merge(var.overrides.extra_environment, {
    OPENWORK_MANAGED_TASK_REVISION = var.tls_task_revision
  })
  platform_database = merge(local.tuned.database, {
    backup_retention_days = 7
    deletion_protection   = !var.test_disposable
    skip_final_snapshot   = var.test_disposable
    apply_immediately     = true
  })
}

check "existing_network_inputs" {
  assert {
    condition     = !local.existing || (var.vpc_id != "" && length(var.service_subnet_ids) >= 2 && length(var.load_balancer_subnet_ids) >= 2)
    error_message = "An existing network needs a VPC, two private service subnets and two public load balancer subnets."
  }
}

# Installs before network choice had a single, unconditional network.
moved {
  from = module.network
  to   = module.network[0]
}

module "network" {
  count  = local.existing ? 0 : 1
  source = "./modules/network"
  name   = module.contract.name
}

module "platform" {
  source = "../../../terraform/modules/openwork-aws-ecs"

  # Managed installs deliberately preserve their existing keys and state mode.
  # Write-only conversion is a separate, explicit operation, never an upgrade.
  write_only_secrets     = false
  managed_legacy_secrets = true

  name             = module.contract.name
  openwork_version = var.openwork_version
  den_api_image    = var.den_api_image
  den_web_image    = var.den_web_image
  owner_emails     = [var.owner_email]
  org_name         = "OpenWork"

  vpc_id              = local.network.vpc_id
  alb_subnet_ids      = local.network.public_subnet_ids
  service_subnet_ids  = local.network.private_subnet_ids
  database_subnet_ids = local.network.private_subnet_ids
  assign_public_ip    = false
  # A shared cluster may already run other services (or another OpenWork).
  ecs_cluster_arn     = local.existing ? var.ecs_cluster_arn : ""
  service_name_prefix = local.existing ? "${module.contract.name}-" : ""

  domain_name     = var.domain_name
  route53_zone_id = var.route53_zone_id

  wait_for_steady_state = true
  # The first administrator signs in with the one-time setup code; SSO is
  # configured after setup. Outbound email is optional and set by email.tf.
  require_email_verification = false
  email_from                 = var.email.from
  smtp                       = { host = var.email.smtp_host, port = var.email.smtp_port, secure = var.email.smtp_secure }
  extra_secrets              = local.email_secrets

  den_api            = local.tuned.den_api
  den_web            = local.tuned.den_web
  log_retention_days = local.tuned.log_retention_days
  database_ca_bundle = var.database_ca_bundle

  ai_gateway_enabled     = local.gateway_profile
  ai_gateway_domain_name = local.gateway_profile ? local.managed_gateway_host : ""
  ai_gateway_image       = var.ai_gateway_image

  headless_runner              = local.managed_headless_runner
  headless_runner_image        = var.headless_runner_image
  headless_model_secret_arn    = local.managed_model_secret_arn
  headless_computer            = var.headless_computer
  daytona                      = var.daytona
  headless_computer_secret_arn = var.headless_computer_secret_arn
  workbot                      = local.managed_workbot
  workbot_image                = var.workbot_image
  slack_assistant_enabled      = local.managed_slack_assistant_enabled
  automations_enabled          = true
  extra_environment            = local.platform_extra_environment
  database                     = local.platform_database
}

module "health_agent" {
  source                   = "./modules/health-agent"
  name                     = module.contract.name
  compact_id               = module.contract.compact_id
  deployment_id            = var.deployment_id
  control_plane_origin     = var.control_plane_origin
  interval_minutes         = module.contract.health_interval_minutes
  web_url                  = module.platform.web_url
  api_url                  = module.platform.api_url
  cluster_name             = module.platform.cluster_name
  cluster_arn              = module.platform.cluster_arn
  service_names            = module.platform.service_names
  target_group_arns        = { for key, arn in module.platform.target_group_arns : key => arn if contains(["den_api", "den_web"], key) }
  database_identifier      = module.platform.database_identifier
  certificate_arn          = module.platform.certificate_arn
  workbot_url              = module.platform.workbot_url
  ai_gateway_url           = module.platform.ai_gateway_url
  efs_file_system_id       = module.platform.efs_file_system_id
  runner_backup_vault_name = module.platform.runner_backup_vault_name
  log_retention_days       = local.tuned.log_retention_days
}

# ---- Contract outputs (identical on every cloud) ----
output "web_url" { value = module.platform.web_url }
output "api_url" { value = module.platform.api_url }
output "setup_url" { value = module.platform.setup_url }
output "health_agent" { value = module.health_agent.function_name }

# ---- AWS outputs used by the runner's verification ----
output "cluster_name" { value = module.platform.cluster_name }
output "service_names" { value = module.platform.service_names }
output "secret_arn" { value = module.platform.secret_arn }
output "task_definition_arns" { value = module.platform.task_definition_arns }
