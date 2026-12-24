# Outbound email inputs; mocked plans are not a cloud qualification run.
mock_provider "aws" {
  mock_data "aws_availability_zones" { defaults = { names = ["us-east-1a", "us-east-1b"] } }
  mock_data "aws_iam_policy_document" { defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" } }
  mock_data "aws_caller_identity" { defaults = { account_id = "123456789012" } }
  mock_data "aws_region" { defaults = { name = "us-east-1", region = "us-east-1" } }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:/ecs/test" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/test"
      domain_validation_options = [
        { domain_name = "openwork.example.com", resource_record_name = "_a.openwork.example.com.", resource_record_type = "CNAME", resource_record_value = "_a.acm-validations.aws." },
        { domain_name = "api.openwork.example.com", resource_record_name = "_b.api.openwork.example.com.", resource_record_type = "CNAME", resource_record_value = "_b.acm-validations.aws." },
        { domain_name = "chat.openwork.example.com", resource_record_name = "_c.chat.openwork.example.com.", resource_record_type = "CNAME", resource_record_value = "_c.acm-validations.aws." },
        { domain_name = "models.openwork.example.com", resource_record_name = "_d.models.openwork.example.com.", resource_record_type = "CNAME", resource_record_value = "_d.acm-validations.aws." },
      ]
    }
  }
  mock_resource "aws_ecs_cluster" {
    defaults = { arn = "arn:aws:ecs:us-east-1:123456789012:cluster/test" }
  }
}
mock_provider "random" {}
mock_provider "archive" {}
mock_provider "http" {
  mock_data "http" { defaults = { status_code = 200, response_body = "-----BEGIN CERTIFICATE-----test" } }
}

variables {
  deployment_id        = "0cf7aa5c-4c1a-43dc-ac34-819509b527fa"
  domain_name          = "openwork.example.com"
  owner_email          = "admin@example.com"
  openwork_version     = "0.18.58"
  control_plane_origin = "https://control.example.test"
  region               = "us-east-1"
  account_id           = "123456789012"
  route53_zone_id      = "ZTEST123"
}

run "email_is_off_by_default" {
  command = plan
  assert {
    condition     = var.email.smtp_host == "" && var.email.from == "" && length(local.email_secrets) == 0
    error_message = "A deployment sends no email and references no credential unless outbound email is configured."
  }
}

run "smtp_relay_uses_a_customer_credential_reference" {
  command = plan
  variables {
    email = { from = "openwork@example.com", smtp_host = "smtp.example.com", smtp_port = 465, smtp_secure = true, credentials_secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:smtp-abcdef" }
  }
  assert {
    condition     = length(local.email_secrets) == 2 && local.email_secrets.SMTP_USER == "arn:aws:secretsmanager:us-east-1:123456789012:secret:smtp-abcdef:username::" && local.email_secrets.SMTP_PASS == "arn:aws:secretsmanager:us-east-1:123456789012:secret:smtp-abcdef:password::"
    error_message = "ECS reads the username and password keys of the referenced secret; Terraform holds only the reference."
  }
}

run "relay_without_sign_in_needs_no_credential" {
  command = plan
  variables { email = { from = "openwork@example.com", smtp_host = "relay.example.com", smtp_port = 25 } }
  assert {
    condition     = length(local.email_secrets) == 0
    error_message = "An unauthenticated relay references no secret."
  }
}

run "smtp_host_needs_a_sender" {
  command = plan
  variables { email = { smtp_host = "smtp.example.com" } }
  expect_failures = [var.email]
}

run "smtp_credential_must_belong_to_selected_account" {
  command = plan
  variables { email = { from = "openwork@example.com", smtp_host = "smtp.example.com", credentials_secret_arn = "arn:aws:secretsmanager:us-east-1:999999999999:secret:smtp-abcdef" } }
  expect_failures = [var.email]
}

run "smtp_credential_cannot_select_json_field" {
  command = plan
  variables { email = { from = "openwork@example.com", smtp_host = "smtp.example.com", credentials_secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:smtp-abcdef:password::" } }
  expect_failures = [var.email]
}
