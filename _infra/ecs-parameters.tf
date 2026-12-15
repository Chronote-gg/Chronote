# Only the two static, whole-string credentials with ECS as their sole
# deployed value reader are eligible. Provision each Standard SecureString
# out of band under the existing app_general key. No parameter values in state.
variable "ECS_DISCORD_CLIENT_SECRET_SOURCE" {
  type        = string
  default     = "secrets-manager"
  nullable    = false
  description = "Discord OAuth client secret. prepare grants access for migration or rollback while still reading Secrets Manager."
  validation {
    condition     = contains(["secrets-manager", "prepare", "ssm"], var.ECS_DISCORD_CLIENT_SECRET_SOURCE)
    error_message = "Choose secrets-manager, prepare or ssm for the Discord client secret."
  }
}

variable "ECS_STRIPE_WEBHOOK_SECRET_SOURCE" {
  type        = string
  default     = "secrets-manager"
  nullable    = false
  description = "Stripe webhook signing secret. prepare grants access for migration or rollback while still reading Secrets Manager."
  validation {
    condition     = contains(["secrets-manager", "prepare", "ssm"], var.ECS_STRIPE_WEBHOOK_SECRET_SOURCE)
    error_message = "Choose secrets-manager, prepare or ssm for the Stripe webhook secret."
  }
}

# Changing a reader never schedules deletion. Only a separate, exact source
# name can retire an already migrated entry. Keep that input after retirement.
variable "RETIRE_DISCORD_CLIENT_SECRET_NAME" {
  type        = string
  default     = ""
  nullable    = false
  description = "Legacy Secrets Manager name to retire after all Discord client secret readers and rollback paths have been verified."
  validation {
    condition     = var.RETIRE_DISCORD_CLIENT_SECRET_NAME == "" || (var.ECS_DISCORD_CLIENT_SECRET_SOURCE == "ssm" && var.RETIRE_DISCORD_CLIENT_SECRET_NAME == "${local.secrets_prefix}/discord-client-secret")
    error_message = "Retirement requires the exact Discord client secret name in this environment and an SSM reader."
  }
}

variable "RETIRE_STRIPE_WEBHOOK_SECRET_NAME" {
  type        = string
  default     = ""
  nullable    = false
  description = "Legacy Secrets Manager name to retire after all Stripe webhook readers and rollback paths have been verified."
  validation {
    condition     = var.RETIRE_STRIPE_WEBHOOK_SECRET_NAME == "" || (var.ECS_STRIPE_WEBHOOK_SECRET_SOURCE == "ssm" && var.RETIRE_STRIPE_WEBHOOK_SECRET_NAME == "${local.secrets_prefix}/stripe-webhook-secret")
    error_message = "Retirement requires the exact Stripe webhook secret name in this environment and an SSM reader."
  }
}

moved {
  from = aws_secretsmanager_secret.discord_client_secret
  to   = aws_secretsmanager_secret.discord_client_secret[0]
}

moved {
  from = aws_secretsmanager_secret.stripe_webhook_secret
  to   = aws_secretsmanager_secret.stripe_webhook_secret[0]
}

locals {
  ecs_parameter_arns = {
    for name, source in {
      discord-client-secret = var.ECS_DISCORD_CLIENT_SECRET_SOURCE
      stripe-webhook-secret = var.ECS_STRIPE_WEBHOOK_SECRET_SOURCE
    } : name => "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/${local.secrets_prefix}/${name}"
    if source != "secrets-manager"
  }
  discord_client_secret_arn     = one(aws_secretsmanager_secret.discord_client_secret[*].arn)
  stripe_webhook_secret_arn     = one(aws_secretsmanager_secret.stripe_webhook_secret[*].arn)
  ecs_discord_client_secret_arn = var.ECS_DISCORD_CLIENT_SECRET_SOURCE == "ssm" ? local.ecs_parameter_arns["discord-client-secret"] : local.discord_client_secret_arn
  ecs_stripe_webhook_secret_arn = var.ECS_STRIPE_WEBHOOK_SECRET_SOURCE == "ssm" ? local.ecs_parameter_arns["stripe-webhook-secret"] : local.stripe_webhook_secret_arn

  deploy_secret_arns = compact([
    aws_secretsmanager_secret.discord_bot_token.arn,
    local.discord_client_secret_arn,
    aws_secretsmanager_secret.oauth_secret.arn,
    aws_secretsmanager_secret.openai_api_key.arn,
    aws_secretsmanager_secret.langfuse_public_key.arn,
    aws_secretsmanager_secret.langfuse_secret_key.arn,
    aws_secretsmanager_secret.stripe_secret_key.arn,
    local.stripe_webhook_secret_arn,
  ])
  # Deployments check parameter ownership without permission to read values.
  deploy_parameter_metadata = length(local.ecs_parameter_arns) == 0 ? [] : [{
    Sid      = "ParameterMetadataOnly"
    Effect   = "Allow"
    Action   = ["ssm:ListTagsForResource"]
    Resource = values(local.ecs_parameter_arns)
  }]
}

# The execution role already has kms:Decrypt on app_general. The application
# and deployment roles need no permission to retrieve parameter values.
resource "aws_iam_role_policy" "ecs_parameter_reads" {
  count = length(local.ecs_parameter_arns) == 0 ? 0 : 1
  role  = aws_iam_role.ecs_task_execution_role.name
  name  = "${local.name_prefix}-ecs-parameters"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameters"]
      Resource = values(local.ecs_parameter_arns)
      Condition = { StringEquals = {
        "aws:ResourceTag/Project"     = local.secrets_tags.Project
        "aws:ResourceTag/Environment" = local.secrets_tags.Environment
      } }
    }]
  })
  lifecycle {
    precondition {
      condition     = var.project_name == "meeting-notes" && contains(["prod", "sandbox"], var.environment) && var.aws_region == "us-east-1"
      error_message = "Parameter Store references require the reviewed project, environment and AWS provider region."
    }
  }
}
