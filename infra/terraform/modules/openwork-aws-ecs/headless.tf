# Headless runner and Workbot.
#
# The runner is Den's private agent service: Slack replies, headless
# Automations and Workbot turns run there. It calls the model directly and
# reaches tools through Den's public /mcp/agent with short-lived member-scoped
# tokens Den mints per turn. Den and Workbot reach it through ECS Service
# Connect at http://headless-runner:8795. State is one SQLite file, so it runs
# as a single task with its data on EFS, unless external_url selects an existing
# cell fleet on celld or workerd. Workbot is a diskless public chat app at workbot.domain_name
# whose turns run on either backend.

locals {
  runner_count         = local.runner_managed ? 1 : 0
  runner_secrets_count = local.runner_enabled ? 1 : 0
  # Workbot needs the runner; den-api's precondition reports the mistake.
  workbot_count = local.workbot_enabled && local.runner_enabled ? 1 : 0
  efs_count     = local.runner_managed ? 1 : 0

  runner_secret_values = local.runner_enabled ? { for k, v in {
    HEADLESS_API_TOKEN     = local.runner_managed ? random_password.runner_token[0].result : var.headless_runner_token
    HEADLESS_MODEL_API_KEY = local.runner_managed ? var.headless_model_api_key : ""
    DAYTONA_API_KEY        = local.runner_managed && var.headless_computer.provider == "daytona" ? var.daytona_api_key : ""
    FREESTYLE_API_KEY      = local.runner_managed && var.headless_computer.provider == "freestyle" ? var.headless_computer_api_key : ""
    # Managed installs isolate the session key so enabling Workbot cannot replace
    # the protected runner token version. Direct callers retain their old layout.
    WORKBOT_SESSION_SECRET = var.managed_legacy_secrets ? "" : try(random_password.workbot_session[0].result, "")
  } : k => v if v != "" } : {}

  runner_secret_ref = local.runner_enabled ? "${aws_secretsmanager_secret.runner[0].arn}:HEADLESS_API_TOKEN::" : ""
  runner_external_secrets = local.runner_managed ? merge(
    var.headless_model_secret_arn != "" ? { HEADLESS_MODEL_API_KEY = var.headless_model_secret_arn } : {},
    var.headless_computer_secret_arn != "" && var.headless_computer.provider != "off" ? {
      (var.headless_computer.provider == "daytona" ? "DAYTONA_API_KEY" : "FREESTYLE_API_KEY") = var.headless_computer_secret_arn
    } : {},
  ) : {}
  workbot_session_secret_ref = local.workbot_count == 0 ? "" : (
    var.managed_legacy_secrets ? "${aws_secretsmanager_secret.workbot[0].arn}:WORKBOT_SESSION_SECRET::" : "${aws_secretsmanager_secret.runner[0].arn}:WORKBOT_SESSION_SECRET::"
  )
}

resource "aws_secretsmanager_secret" "workbot" {
  count = var.managed_legacy_secrets ? local.workbot_count : 0

  name_prefix             = "${var.name}-workbot-"
  description             = "OpenWork Workbot cookie signing secret (${var.name})"
  recovery_window_in_days = var.secret_recovery_window_days
  tags                    = var.tags
}

resource "aws_secretsmanager_secret_version" "workbot" {
  count = var.managed_legacy_secrets ? local.workbot_count : 0

  secret_id     = aws_secretsmanager_secret.workbot[0].id
  secret_string = jsonencode({ WORKBOT_SESSION_SECRET = random_password.workbot_session[0].result })
}

# Secrets only the runner and Workbot use, kept out of the shared app secret so
# den-web never receives them. den-api gets just the runner token.
resource "random_password" "runner_token" {
  count = local.runner_count

  length  = 48
  special = false
}

resource "random_password" "workbot_session" {
  count = local.workbot_count

  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "runner" {
  count = local.runner_secrets_count

  name_prefix             = "${var.name}-runner-"
  description             = "OpenWork headless runner and Workbot secrets (${var.name})"
  recovery_window_in_days = var.secret_recovery_window_days
  tags                    = var.tags
}

resource "aws_secretsmanager_secret_version" "runner" {
  count = local.runner_secrets_count

  secret_id     = aws_secretsmanager_secret.runner[0].id
  secret_string = jsonencode(local.runner_secret_values)
}

# Persistent storage ---------------------------------------------------------

resource "aws_efs_file_system" "agents" {
  count = local.efs_count

  creation_token = "${var.name}-agents"
  encrypted      = true
  tags           = merge(var.tags, { Name = "${var.name}-agents" })
}

resource "aws_security_group" "efs" {
  count = local.efs_count

  name_prefix = "${var.name}-efs-"
  description = "OpenWork agent data (EFS)"
  vpc_id      = var.vpc_id
  tags        = merge(var.tags, { Name = "${var.name}-efs" })

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "efs_from_tasks" {
  count = local.efs_count

  security_group_id            = aws_security_group.efs[0].id
  from_port                    = 2049
  to_port                      = 2049
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.tasks.id
}

# One mount target per service subnet. EFS allows one per availability zone,
# so service_subnet_ids must be in different zones (the usual layout). Counted
# by position because subnet ids may only be known after apply.
resource "aws_efs_mount_target" "agents" {
  count = local.runner_managed ? length(var.service_subnet_ids) : 0

  file_system_id  = aws_efs_file_system.agents[0].id
  subnet_id       = var.service_subnet_ids[count.index]
  security_groups = [aws_security_group.efs[0].id]
}

resource "aws_efs_access_point" "runner" {
  count = local.runner_count

  file_system_id = aws_efs_file_system.agents[0].id
  tags           = merge(var.tags, { Name = "${var.name}-headless-runner" })

  posix_user {
    uid = 1000
    gid = 1000
  }

  root_directory {
    path = "/headless-runner"
    creation_info {
      owner_uid   = 1000
      owner_gid   = 1000
      permissions = "750"
    }
  }
}

# Workbot stores sign-in state in encrypted cookies; it needs no EFS access point.

# den-api and Workbot call the runner over Service Connect.
resource "aws_vpc_security_group_ingress_rule" "tasks_self_runner" {
  count = local.runner_count

  security_group_id            = aws_security_group.tasks.id
  from_port                    = 8795
  to_port                      = 8795
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.tasks.id
}

# Headless runner --------------------------------------------------------------

resource "aws_cloudwatch_log_group" "runner" {
  count = local.runner_count

  name              = "/ecs/${var.name}/headless-runner"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

# Legacy state may contain skip_destroy=false; forget it without provider Delete.
removed {
  from = aws_ecs_task_definition.runner
  lifecycle { destroy = false }
}

resource "aws_ecs_task_definition" "runner_v1" {
  count        = local.runner_count
  skip_destroy = true

  family                   = "${var.name}-headless-runner"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.headless_runner.cpu
  memory                   = var.headless_runner.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  tags                     = var.tags

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }

  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = aws_efs_file_system.agents[0].id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = aws_efs_access_point.runner[0].id
        iam             = "DISABLED"
      }
    }
  }

  container_definitions = jsonencode([
    {
      name         = "headless-runner"
      image        = local.runner_image
      essential    = true
      portMappings = [{ name = "runner", containerPort = 8795, protocol = "tcp", appProtocol = "http" }]
      mountPoints  = [{ sourceVolume = "data", containerPath = "/var/data" }]
      environment = [for e in [
        { name = "HEADLESS_COMPUTER", value = var.headless_computer.provider },
        { name = "HEADLESS_COMPUTER_SNAPSHOT", value = var.headless_computer.snapshot },
        { name = "HEADLESS_COMPUTER_PAUSE_SECONDS", value = tostring(var.headless_computer.pause_seconds) },
        { name = "HEADLESS_COMPUTER_KEEP_DAYS", value = tostring(var.headless_computer.keep_days) },
        { name = "HEADLESS_COMPUTER_SCOPE", value = var.headless_computer.provider == "daytona" ? var.name : "" },
        { name = "DAYTONA_API_URL", value = var.headless_computer.provider == "daytona" ? var.daytona.api_url : "" },
        { name = "DAYTONA_TARGET", value = var.headless_computer.provider == "daytona" ? var.daytona.target : "" },
        { name = "HEADLESS_PORT", value = "8795" },
        { name = "HEADLESS_DB_PATH", value = "/var/data/headless.sqlite" },
        { name = "HEADLESS_MODEL_PROTOCOL", value = var.headless_runner.model_protocol },
        { name = "HEADLESS_MODEL_BASE_URL", value = var.headless_runner.model_base_url },
        { name = "HEADLESS_MODEL", value = var.headless_runner.model },
        # Tools come from Den's public MCP endpoint, which must be https.
        { name = "HEADLESS_MCP_URL", value = "${local.api_url}/mcp/agent" },
        # Uploads and files the agent hands back live next to the database.
        { name = "HEADLESS_FILES", value = "disk" },
      ] : e if e.value != ""]
      secrets = concat(
        [for k in keys(local.runner_secret_values) : { name = k, valueFrom = "${aws_secretsmanager_secret.runner[0].arn}:${k}::" } if k != "WORKBOT_SESSION_SECRET"],
        [for k, arn in local.runner_external_secrets : { name = k, valueFrom = arn }],
      )
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.runner[0].name
          "awslogs-region"        = local.region
          "awslogs-stream-prefix" = "headless-runner"
        }
      }
    },
  ])

  lifecycle {
    precondition {
      condition     = var.headless_runner.model != ""
      error_message = "headless_runner.enabled needs headless_runner.model (a model id at headless_runner.model_base_url)."
    }
    precondition {
      condition     = var.headless_computer.provider != "daytona" || ((var.daytona_api_key != "" || var.headless_computer_secret_arn != "") && var.headless_computer.snapshot != "")
      error_message = "Daytona computers need daytona_api_key or headless_computer_secret_arn, and headless_computer.snapshot (a computer image, not the Web image)."
    }
    precondition {
      condition     = var.headless_computer.provider != "freestyle" || var.headless_computer_api_key != "" || var.headless_computer_secret_arn != ""
      error_message = "Freestyle computers need headless_computer_api_key or headless_computer_secret_arn."
    }
  }
}

resource "aws_ecs_service" "runner" {
  count = local.runner_count

  name                  = "${var.service_name_prefix}headless-runner"
  cluster               = local.cluster_arn
  task_definition       = aws_ecs_task_definition.runner_v1[0].arn
  desired_count         = 1
  launch_type           = "FARGATE"
  wait_for_steady_state = var.wait_for_steady_state
  propagate_tags        = "SERVICE"
  tags                  = var.tags

  # One SQLite file: never run two tasks against it, even during a deploy.
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = var.service_subnet_ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = var.assign_public_ip
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_private_dns_namespace.this.arn
    service {
      port_name      = "runner"
      discovery_name = "headless-runner"
      client_alias {
        port     = 8795
        dns_name = "headless-runner"
      }
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  depends_on = [aws_efs_mount_target.agents, aws_secretsmanager_secret_version.runner]
}

# Workbot --------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "workbot" {
  count = local.workbot_count

  name              = "/ecs/${var.name}/workbot"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

resource "aws_lb_target_group" "workbot" {
  count = local.workbot_count

  name                 = "${var.name}-workbot"
  port                 = 3020
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30
  tags                 = var.tags

  health_check {
    path                = "/healthz"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 5
  }
}

resource "aws_lb_listener_rule" "workbot_host" {
  count = local.workbot_count

  listener_arn = local.listener_arn
  priority     = var.workbot_listener_rule_priority
  tags         = var.tags

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.workbot[0].arn
  }

  condition {
    host_header {
      values = [local.workbot_host]
    }
  }
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb_workbot" {
  count = local.workbot_count

  security_group_id            = aws_security_group.tasks.id
  from_port                    = 3020
  to_port                      = 3020
  ip_protocol                  = "tcp"
  referenced_security_group_id = local.alb_security_group_id
}

removed {
  from = aws_ecs_task_definition.workbot
  lifecycle { destroy = false }
}

resource "aws_ecs_task_definition" "workbot_v1" {
  count        = local.workbot_count
  skip_destroy = true

  family                   = "${var.name}-workbot"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.workbot.cpu
  memory                   = var.workbot.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  tags                     = var.tags

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }

  # Stateless: the shared WORKBOT_SESSION_SECRET seals each member's cookie.

  container_definitions = jsonencode([
    {
      name         = "workbot"
      image        = local.workbot_image
      essential    = true
      portMappings = [{ name = "workbot", containerPort = 3020, protocol = "tcp", appProtocol = "http" }]
      environment = [
        { name = "WORKBOT_PORT", value = "3020" },
        { name = "WORKBOT_PUBLIC_URL", value = local.workbot_url },
        { name = "WORKBOT_DEN_API_URL", value = local.api_url },
        { name = "WORKBOT_DEN_WEB_URL", value = local.web_url },
        { name = "WORKBOT_RUNNER_URL", value = local.runner_url },
      ]
      secrets = [
        { name = "WORKBOT_RUNNER_TOKEN", valueFrom = local.runner_secret_ref },
        { name = "WORKBOT_SESSION_SECRET", valueFrom = local.workbot_session_secret_ref },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.workbot[0].name
          "awslogs-region"        = local.region
          "awslogs-stream-prefix" = "workbot"
        }
      }
    },
  ])
}

resource "aws_ecs_service" "workbot" {
  count = local.workbot_count

  name                  = "${var.service_name_prefix}workbot"
  cluster               = local.cluster_arn
  task_definition       = aws_ecs_task_definition.workbot_v1[0].arn
  desired_count         = var.workbot.desired_count
  launch_type           = "FARGATE"
  wait_for_steady_state = var.wait_for_steady_state
  propagate_tags        = "SERVICE"
  tags                  = var.tags

  health_check_grace_period_seconds  = 60
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  network_configuration {
    subnets          = var.service_subnet_ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = var.assign_public_ip
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.workbot[0].arn
    container_name   = "workbot"
    container_port   = 3020
  }

  # Only the module-managed Node runner uses Service Connect.
  dynamic "service_connect_configuration" {
    for_each = local.runner_managed ? [1] : []
    content {
      enabled   = true
      namespace = aws_service_discovery_private_dns_namespace.this.arn
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  depends_on = [aws_lb_listener_rule.workbot_host, aws_secretsmanager_secret_version.runner, aws_secretsmanager_secret_version.workbot, aws_ecs_service.runner]
}
