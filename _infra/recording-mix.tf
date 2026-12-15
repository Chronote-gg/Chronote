variable "FINISH_WORKER_IMAGE_DIGEST" {
  description = "Reviewed linux/amd64 image used when Terraform creates a finish worker. Release jobs update existing functions. Empty disables the finish workers."
  type        = string
  default     = ""
  validation {
    condition     = var.FINISH_WORKER_IMAGE_DIGEST == "" || can(regex("^sha256:[a-f0-9]{64}$", var.FINISH_WORKER_IMAGE_DIGEST))
    error_message = "Specify an immutable ECR image digest."
  }
}

variable "COMPRESS_CHECKPOINT_MANIFESTS" {
  description = "Store eligible new recording manifests as gzip after confirming the current and rollback readers in this environment."
  type        = bool
  default     = false
}

variable "ENABLE_FINISH_WORKER_VERSIONS" {
  description = "Publish a pair of finish-worker versions and pin new ECS releases to it."
  type        = bool
  default     = false
}

locals {
  finish_worker_workspace = (terraform.workspace == "sandbox" && var.environment == "sandbox") || (terraform.workspace == "default" && var.environment == "prod")
  finish_workers_enabled  = local.finish_worker_workspace && var.FINISH_WORKER_IMAGE_DIGEST != ""
  recording_mix_environment = flatten([for workers in module.recording_mix : [
    { name = "RECORDING_MIX_FUNCTION", value = workers.function_name },
    { name = "NOTES_FINISH_FUNCTION", value = workers.notes_name }
  ]])
}

resource "aws_ecr_repository_policy" "finish_workers" {
  # Sandbox already has a Lambda-managed pull grant. This owns the grant on the
  # Production repository, which had no repository policy before activation.
  count      = local.finish_workers_enabled && var.environment == "prod" ? 1 : 0
  repository = aws_ecr_repository.app_ecr_repo.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "LambdaECRImageRetrievalPolicy"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
      Condition = {
        ArnLike = {
          "aws:SourceArn" = [
            "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-recording-mix",
            "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-notes-finish"
          ]
        }
      }
    }]
  })
}

module "recording_mix" {
  count         = local.finish_workers_enabled ? 1 : 0
  source        = "./modules/recording-mix"
  name          = "${local.name_prefix}-recording-mix"
  bucket_arn    = aws_s3_bucket.transcripts.arn
  bucket_name   = local.transcripts_bucket_name
  prefix        = var.TRANSCRIPTS_PREFIX
  kms_key_arn   = aws_kms_key.app_general.arn
  bot_role_name = aws_iam_role.ecs_task_app_role.name
  region        = var.aws_region
  image_uri     = "${aws_ecr_repository.app_ecr_repo.repository_url}@${var.FINISH_WORKER_IMAGE_DIGEST}"
  history_arn   = aws_dynamodb_table.meeting_history_table.arn
  stream_arn    = aws_dynamodb_table.meeting_history_table.stream_arn
  stream_start  = var.environment == "prod" ? "LATEST" : "TRIM_HORIZON"
  alert_actions = aws_sns_topic.critical_alerts[*].arn
  table_prefix  = "${local.name_prefix}-"
  notes_env = {
    ENABLE_OAUTH                      = "false"
    ENABLE_MCP                        = "false"
    APP_CONFIG_ENABLED                = "false"
    METRICS_NAMESPACE                 = local.lifecycle_metrics_namespace
    OPENAI_ORGANIZATION_ID            = var.OPENAI_ORGANIZATION_ID
    OPENAI_PROJECT_ID                 = var.OPENAI_PROJECT_ID
    NOTION_CLIENT_ID                  = var.NOTION_CLIENT_ID
    NOTION_REDIRECT_URI               = var.NOTION_REDIRECT_URI != "" ? var.NOTION_REDIRECT_URI : "${local.api_base_url}/api/notion/callback"
    FRONTEND_SITE_URL                 = var.FRONTEND_SITE_URL
    DISCORD_CLIENT_ID                 = var.DISCORD_CLIENT_ID
    LANGFUSE_BASE_URL                 = var.LANGFUSE_BASE_URL
    LANGFUSE_PROMPT_LABEL             = var.LANGFUSE_PROMPT_LABEL
    LANGFUSE_TRACING_ENABLED          = var.LANGFUSE_TRACING_ENABLED
    LANGFUSE_TRACING_ENVIRONMENT      = var.environment == "sandbox" ? "sandbox" : var.LANGFUSE_TRACING_ENVIRONMENT
    POSTHOG_KEY                       = var.POSTHOG_KEY
    STRIPE_MODE                       = var.STRIPE_MODE
    STRIPE_SUCCESS_URL                = var.STRIPE_SUCCESS_URL
    STRIPE_CANCEL_URL                 = var.STRIPE_CANCEL_URL
    STRIPE_RENEWAL_GRACE_ENABLED      = tostring(var.STRIPE_RENEWAL_GRACE_ENABLED)
    STRIPE_PRICE_BASIC                = var.STRIPE_PRICE_BASIC
    STRIPE_PRICE_LOOKUP_BASIC_MONTHLY = var.STRIPE_PRICE_LOOKUP_BASIC_MONTHLY
    STRIPE_PRICE_LOOKUP_BASIC_ANNUAL  = var.STRIPE_PRICE_LOOKUP_BASIC_ANNUAL
    STRIPE_PRICE_LOOKUP_PRO_MONTHLY   = var.STRIPE_PRICE_LOOKUP_PRO_MONTHLY
    STRIPE_PRICE_LOOKUP_PRO_ANNUAL    = var.STRIPE_PRICE_LOOKUP_PRO_ANNUAL
  }
  notes_secrets = merge({
    DISCORD_BOT_TOKEN = aws_secretsmanager_secret.discord_bot_token.arn
    OPENAI_API_KEY    = aws_secretsmanager_secret.openai_api_key.arn
    STRIPE_SECRET_KEY = aws_secretsmanager_secret.stripe_secret_key.arn
    }, var.NOTION_CLIENT_ID == "" ? {} : {
    NOTION_CLIENT_SECRET           = aws_secretsmanager_secret.notion_client_secret.arn
    NOTION_TOKEN_ENCRYPTION_SECRET = aws_secretsmanager_secret.oauth_secret.arn
    }, var.LANGFUSE_PUBLIC_KEY == "" || var.LANGFUSE_SECRET_KEY == "" ? {} : {
    LANGFUSE_PUBLIC_KEY = aws_secretsmanager_secret.langfuse_public_key.arn
    LANGFUSE_SECRET_KEY = aws_secretsmanager_secret.langfuse_secret_key.arn
  })
  notes_read_tables = [aws_dynamodb_table.server_context_table.arn, aws_dynamodb_table.channel_context_table.arn, aws_dynamodb_table.dictionary_table.arn,
  aws_dynamodb_table.guild_subscription_table.arn, aws_dynamodb_table.entitlement_grant_table.arn, aws_dynamodb_table.config_overrides_table.arn]
  notes_write_tables = [aws_dynamodb_table.meeting_user_index_table.arn, aws_dynamodb_table.interaction_receipt_table.arn, aws_dynamodb_table.notion_integration_table.arn]
  depends_on         = [aws_ecr_repository_policy.finish_workers]
}

# Both release workflows can read their image and promote just these two functions.
resource "aws_iam_role_policy" "finish_worker_release" {
  count = local.finish_workers_enabled ? 1 : 0
  name  = "${local.name_prefix}-finish-worker-release"
  role  = var.environment == "prod" ? aws_iam_role.production_deploy[0].name : aws_iam_role.sandbox_deploy[0].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([{
      Effect   = "Allow"
      Action   = ["lambda:GetFunction", "lambda:GetFunctionConfiguration", "lambda:InvokeFunction", "lambda:UpdateFunctionCode"]
      Resource = module.recording_mix[0].function_arns
      }, {
      Effect   = "Allow"
      Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
      Resource = aws_ecr_repository.app_ecr_repo.arn
      }, {
      Effect   = "Allow"
      Action   = ["lambda:PublishVersion", "lambda:ListVersionsByFunction"]
      Resource = module.recording_mix[0].function_arns
      }, {
      Effect   = "Allow"
      Action   = ["lambda:GetFunction", "lambda:InvokeFunction"]
      Resource = [for arn in module.recording_mix[0].function_arns : "${arn}:*"]
      }], [for statement in [
      {
        Sid      = "CreateNotesImageEncryptionGrant"
        Effect   = "Allow"
        Action   = "kms:CreateGrant"
        Resource = aws_kms_key.app_general.arn
        Condition = {
          StringEquals = {
            "kms:ViaService"                               = "lambda.${var.aws_region}.amazonaws.com"
            "kms:GrantConstraintType"                      = "EncryptionContextSubset"
            "kms:EncryptionContext:aws:lambda:FunctionArn" = module.recording_mix[0].notes_arn
          }
          Bool                        = { "kms:GrantIsForAWSResource" = "true" }
          "ForAllValues:StringEquals" = { "kms:GrantOperations" = ["GenerateDataKey"] }
        }
      },
      {
        Sid      = "DecryptNotesImageUpdateContext"
        Effect   = "Allow"
        Action   = ["kms:Decrypt", "kms:GenerateDataKey"]
        Resource = aws_kms_key.app_general.arn
        Condition = {
          StringEquals = {
            "kms:ViaService"                               = "lambda.${var.aws_region}.amazonaws.com"
            "kms:EncryptionContext:aws:lambda:FunctionArn" = module.recording_mix[0].notes_arn
          }
        }
      },
    ] : statement if var.environment == "prod"])
  })
}

resource "github_actions_environment_variable" "finish_worker_release" {
  for_each      = toset(local.finish_workers_enabled ? (var.environment == "prod" ? local.production_deploy_environments : ["sandbox"]) : [])
  repository    = data.github_repository.repo.name
  environment   = each.value
  variable_name = "FINISH_WORKER_DEPLOY_PREFIX"
  value         = local.name_prefix
  depends_on = [
    aws_iam_role_policy.finish_worker_release,
    github_repository_environment.production_deploy,
    github_repository_environment.repo_env,
  ]
}

resource "github_actions_environment_variable" "finish_worker_versions" {
  for_each      = var.ENABLE_FINISH_WORKER_VERSIONS ? github_actions_environment_variable.finish_worker_release : {}
  repository    = each.value.repository
  environment   = each.value.environment
  variable_name = "ENABLE_FINISH_WORKER_VERSIONS"
  value         = "true"
  depends_on    = [module.recording_mix]
}
