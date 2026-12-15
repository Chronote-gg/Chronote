variable "PRODUCTION_TUNNEL_CAPACITY_VERIFIED" {
  description = "Confirm a 1,920 MiB worker and 128 MiB connector passed the recording and shutdown rehearsal before prepare."
  type        = bool
  default     = false
  nullable    = false
}

variable "PRODUCTION_TUNNEL_STAGE" {
  description = "off keeps the existing ALB. prepare adds the parallel route. serve changes DNS. retire removes the already detached ALB."
  type        = string
  default     = "off"
  nullable    = false

  validation {
    condition = var.PRODUCTION_TUNNEL_STAGE == "off" ? (
      var.environment != "prod" || var.ENABLE_API_ALB
      ) : (
      var.PRODUCTION_TUNNEL_CAPACITY_VERIFIED &&
      contains(["prepare", "serve", "retire"], var.PRODUCTION_TUNNEL_STAGE) &&
      var.environment == "prod" && var.github_environment == "production" &&
      var.project_name == "meeting-notes" && var.aws_region == "us-east-1" &&
      var.API_DOMAIN == "api.chronote.gg" && trimsuffix(var.HOSTED_ZONE_NAME, ".") == "chronote.gg" &&
      trimspace(var.alert_email) != "" &&
      var.ENABLE_API_ALB == (var.PRODUCTION_TUNNEL_STAGE != "retire") &&
      (var.ENABLE_API_ALB || (!var.ENABLE_API_ALB_DELETION_PROTECTION && !var.enable_production_introduction_roles))
    )
    error_message = "Set PRODUCTION_TUNNEL_CAPACITY_VERIFIED only after the recording rehearsal. Only the production API with email alerts may use the tunnel. Keep the ALB until retire. Remove introduction authority and disable deletion protection separately first."
  }
}

variable "PRODUCTION_TUNNEL_ID" {
  description = "UUID of a dedicated locally managed production tunnel."
  type        = string
  default     = ""
}

variable "PRODUCTION_TUNNEL_SECRET_ARN" {
  description = "Existing Secrets Manager ARN for the production connector JSON. Never supply the contents."
  type        = string
  default     = ""
}

variable "PRODUCTION_TUNNEL_CLIENT_CERT_ARN" {
  description = "Dedicated Cloudflare-issued client certificate imported into ACM in us-east-1 for CloudFront origin mTLS."
  type        = string
  default     = ""
}

locals {
  production_tunnel_enabled = var.environment == "prod" && var.PRODUCTION_TUNNEL_STAGE != "off"
  production_tunnel_active  = local.production_tunnel_enabled && contains(["serve", "retire"], var.PRODUCTION_TUNNEL_STAGE)
  production_tunnel_origin  = "chronote-prod-tunnel.basicbit.net"
  production_tunnel_uuid    = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
  production_tunnel_secret  = "arn:aws:secretsmanager:us-east-1:${data.aws_caller_identity.current.account_id}:secret:${local.name_prefix}/cloudflare-tunnel-${var.PRODUCTION_TUNNEL_ID}"
  production_tunnel_script  = "scripts/deployment/production-tunnel.cjs"
  api_tunnel_enabled        = local.sandbox_tunnel_enabled || local.production_tunnel_enabled
  production_tunnel_env = local.production_tunnel_enabled ? [
    { name = "PRODUCTION_API_TUNNEL", value = "true" },
    { name = "PRODUCTION_API_TUNNEL_ORIGIN", value = local.production_tunnel_origin },
  ] : []
  production_tunnel_app_health = {
    command = ["CMD", "node", local.production_tunnel_script, "service"]
    # Match the ALB cadence and 5s HTTP deadline. Allow 2s for Node startup.
    interval    = 30
    timeout     = 7
    retries     = 3
    startPeriod = 300
  }

  production_tunnel_command = [
    "/bin/bash", "scripts/deployment/start-production-tunnel.sh", var.PRODUCTION_TUNNEL_ID
  ]

  # START orders shutdown in reverse. The worker signals loopback startup
  # before gating its first registry-ready write and /health on /ready.
  # A later connector outage must not make ECS kill an active recording.
  production_tunnel_container = {
    name                   = "production-cloudflared"
    image                  = aws_ecr_repository.app_ecr_repo.repository_url
    cpu                    = 64
    memory                 = 128
    memoryReservation      = 64
    user                   = "65532:65532"
    readonlyRootFilesystem = true
    essential              = false
    stopTimeout            = 20
    dependsOn              = [{ containerName = "${local.name_prefix}-bot", condition = "START" }]
    command                = local.production_tunnel_command
    secrets                = [{ name = "TUNNEL_CRED_CONTENTS", valueFrom = var.PRODUCTION_TUNNEL_SECRET_ARN }]
    # The launcher emits fixed diagnostic categories, never provider output.
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.app_log_group.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "production-cloudflared"
        mode                    = "non-blocking"
      }
    }
    healthCheck = {
      command     = ["CMD", "node", local.production_tunnel_script, "connector"]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 300
    }
    restartPolicy = { enabled = true, restartAttemptPeriod = 60 }
  }
}

resource "aws_iam_role_policy" "production_tunnel" {
  count = local.production_tunnel_enabled ? 1 : 0
  name  = "${local.name_prefix}-tunnel-credential"
  role  = aws_iam_role.ecs_task_execution_role.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "secretsmanager:GetSecretValue"
      Resource = var.PRODUCTION_TUNNEL_SECRET_ARN
    }]
  })

  lifecycle {
    precondition {
      condition = (
        can(regex("^${local.production_tunnel_uuid}$", var.PRODUCTION_TUNNEL_ID)) &&
        startswith(var.PRODUCTION_TUNNEL_SECRET_ARN, "${local.production_tunnel_secret}-") &&
        can(regex("^[A-Za-z0-9]{6}$", trimprefix(var.PRODUCTION_TUNNEL_SECRET_ARN, "${local.production_tunnel_secret}-")))
      )
      error_message = "Use the dedicated production secret named <production-prefix>/cloudflare-tunnel-<uuid> in this region and account."
    }
  }
}

# The service ignores load_balancer changes. Inspect the live binding rather
# than assuming a change to the Terraform block detaches or reattaches ECS.
data "aws_ecs_service" "production_ingress" {
  count = local.production_tunnel_enabled ? 1 : 0
  # Referencing a resource changing in this plan would defer this check to Apply.
  cluster_arn  = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:cluster/${local.name_prefix}-bot-cluster"
  service_name = "${local.name_prefix}-bot-service"

  lifecycle {
    postcondition {
      condition = !local.production_tunnel_active || (
        self.status == "ACTIVE" && self.desired_count > 0 &&
        self.running_count >= self.desired_count && self.pending_count == 0 &&
        # The saved-plan guard requires a single completed deployment for
        # routing transitions. A protected older worker may still be draining
        # when an unrelated plan runs with an already healthy primary.
        length([for deployment in self.deployments : deployment if deployment.status == "PRIMARY"]) == 1 &&
        alltrue([for deployment in self.deployments :
          deployment.status == "ACTIVE" || (
            deployment.status == "PRIMARY" && deployment.task_definition == self.task_definition &&
            deployment.desired_count == self.desired_count && deployment.running_count == self.desired_count &&
            deployment.pending_count == 0
          )
        ]) && sum(concat([0], [for deployment in self.deployments : deployment.running_count])) == self.running_count
      )
      error_message = "Wait for a fully running primary before serving or retiring. Routing transitions also require all previous tasks to finish."
    }
    postcondition {
      condition     = var.PRODUCTION_TUNNEL_STAGE != "retire" || length(self.load_balancer) == 0
      error_message = "Keep the ALB until ECS is detached and stable on the production connector."
    }
    postcondition {
      condition     = var.PRODUCTION_TUNNEL_STAGE != "prepare" || length(self.load_balancer) == 1
      error_message = "Restore the ALB binding and verify the healthy target before directing DNS back to it."
    }
  }
}

data "aws_ecs_task_definition" "production_ingress" {
  count           = local.production_tunnel_enabled ? 1 : 0
  task_definition = data.aws_ecs_service.production_ingress[0].task_definition

  lifecycle {
    postcondition {
      condition = !local.production_tunnel_active || anytrue([for container in jsondecode(self.container_definitions) :
        container.name == "production-cloudflared" &&
        try(container.command, []) == local.production_tunnel_command &&
        try(container.secrets[0].valueFrom, "") == var.PRODUCTION_TUNNEL_SECRET_ARN
      ])
      error_message = "Deploy and verify this production connector while the ALB still serves the API before changing DNS."
    }
  }
}
