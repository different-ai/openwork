# Outbound email (invitations and sign-in codes) through the customer's SMTP
# relay. Off unless a host and sender are set. The credential is a reference:
# ECS reads its username and password keys at task start, Terraform never does.
variable "email" {
  type = object({
    from                   = optional(string, "")
    smtp_host              = optional(string, "")
    smtp_port              = optional(number, 587)
    smtp_secure            = optional(bool, false)
    credentials_secret_arn = optional(string, "")
  })
  default = {}
  validation {
    condition     = (var.email.smtp_host == "") == (var.email.from == "")
    error_message = "Outbound email needs both a sender address and an SMTP host."
  }
  validation {
    condition     = var.email.credentials_secret_arn == "" || var.email.smtp_host != ""
    error_message = "SMTP credentials need an SMTP host."
  }
  validation {
    condition     = var.email.smtp_port >= 1 && var.email.smtp_port <= 65535 && floor(var.email.smtp_port) == var.email.smtp_port
    error_message = "The SMTP port must be a whole number from 1 to 65535."
  }
  validation {
    condition     = var.email.credentials_secret_arn == "" || can(regex("^arn:(aws|aws-us-gov|aws-cn):secretsmanager:${var.region}:${var.account_id}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$", var.email.credentials_secret_arn))
    error_message = "Use a full Secrets Manager ARN in the deployment account and region, without a JSON-key or version suffix."
  }
}

locals {
  email_secrets = var.email.credentials_secret_arn == "" ? {} : {
    SMTP_USER = "${var.email.credentials_secret_arn}:username::"
    SMTP_PASS = "${var.email.credentials_secret_arn}:password::"
  }
}
