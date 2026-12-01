variable "FINISH_WORKER_IMAGE_DIGEST" {
  description = "Reviewed linux/amd64 finish-worker image in the Sandbox app ECR repository."
  type        = string
  default     = ""
  validation {
    condition     = var.FINISH_WORKER_IMAGE_DIGEST == "" || can(regex("^sha256:[a-f0-9]{64}$", var.FINISH_WORKER_IMAGE_DIGEST))
    error_message = "Specify an immutable ECR image digest."
  }
}

locals {
  sandbox_recording_mix = terraform.workspace == "sandbox" && var.environment == "sandbox" && var.FINISH_WORKER_IMAGE_DIGEST != ""
  recording_mix_environment = flatten([for workers in module.recording_mix : [
    { name = "RECORDING_MIX_FUNCTION", value = workers.function_name },
    { name = "NOTES_FINISH_FUNCTION", value = workers.notes_name }
  ]])
}

module "recording_mix" {
  count         = local.sandbox_recording_mix ? 1 : 0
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
  alert_actions = aws_sns_topic.critical_alerts[*].arn
  table_prefix  = "${local.name_prefix}-"
  notes_env = {
    ENABLE_OAUTH                      = "false"
    ENABLE_MCP                        = "false"
    APP_CONFIG_ENABLED                = "false"
    OPENAI_ORGANIZATION_ID            = var.OPENAI_ORGANIZATION_ID
    OPENAI_PROJECT_ID                 = var.OPENAI_PROJECT_ID
    NOTION_CLIENT_ID                  = var.NOTION_CLIENT_ID
    NOTION_REDIRECT_URI               = var.NOTION_REDIRECT_URI != "" ? var.NOTION_REDIRECT_URI : "${local.api_base_url}/api/notion/callback"
    FRONTEND_SITE_URL                 = var.FRONTEND_SITE_URL
    DISCORD_CLIENT_ID                 = var.DISCORD_CLIENT_ID
    LANGFUSE_BASE_URL                 = var.LANGFUSE_BASE_URL
    LANGFUSE_PROMPT_LABEL             = var.LANGFUSE_PROMPT_LABEL
    LANGFUSE_TRACING_ENABLED          = var.LANGFUSE_TRACING_ENABLED
    LANGFUSE_TRACING_ENVIRONMENT      = "sandbox"
    POSTHOG_KEY                       = var.POSTHOG_KEY
    STRIPE_MODE                       = var.STRIPE_MODE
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
  aws_dynamodb_table.guild_subscription_table.arn, aws_dynamodb_table.entitlement_grant_table.arn]
  notes_write_tables = [aws_dynamodb_table.meeting_user_index_table.arn, aws_dynamodb_table.interaction_receipt_table.arn, aws_dynamodb_table.notion_integration_table.arn]
}
