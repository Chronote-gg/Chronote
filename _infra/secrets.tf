locals {
  secrets_prefix = local.name_prefix
  secrets_tags = {
    Project     = "${var.project_name}-discord-bot"
    Environment = var.environment
  }
}

resource "aws_secretsmanager_secret" "discord_bot_token" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/discord-bot-token"
  description = "Discord bot token"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "discord_client_secret" {
  count                   = var.RETIRE_DISCORD_CLIENT_SECRET_NAME == "" ? 1 : 0
  recovery_window_in_days = 30
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/discord-client-secret"
  description = "Discord OAuth client secret"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "oauth_secret" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/oauth-secret"
  description = "Session/OAuth secret"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "notion_client_secret" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/notion-client-secret"
  description = "Notion OAuth client secret"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "openai_api_key" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/openai-api-key"
  description = "OpenAI API key"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "deepgram_api_key" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/deepgram-api-key"
  description = "Deepgram API key (desktop speaker separation)"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

# A container secret with no version fails every ECS task start, a rollback
# included, so ENABLE_DEEPGRAM applied before the owner sets the key would take
# the service down. The placeholder created while the flag is off prevents that:
# a placeholder key degrades to a Deepgram 401, which falls back to per-segment
# transcription and raises the DeepgramDiarizationFailed alarm. Once the flag is
# on, Terraform stops managing the version, so no later apply can recreate it
# over the real key. Destroying a version that holds AWSCURRENT leaves that
# label in place, so whichever value is current stays current. Turning the flag
# off again recreates the placeholder as the current value. This only protects
# an environment applied at least once with the flag off: where the secret is
# new, apply with the flag off, or put the key, before setting it on.
resource "aws_secretsmanager_secret_version" "deepgram_api_key_placeholder" {
  count     = var.ENABLE_DEEPGRAM ? 0 : 1
  secret_id = aws_secretsmanager_secret.deepgram_api_key.id
  # checkov:skip=CKV_SECRET_6: Deliberate non-secret placeholder; the real key is set outside Terraform.
  secret_string = "placeholder"

  lifecycle {
    ignore_changes = [secret_string]
  }
}

resource "aws_secretsmanager_secret" "langfuse_public_key" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/langfuse-public-key"
  description = "Langfuse public key"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "langfuse_secret_key" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/langfuse-secret-key"
  description = "Langfuse secret key"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret_version" "langfuse_public_key_value" {
  count         = var.LANGFUSE_PUBLIC_KEY != "" ? 1 : 0
  secret_id     = aws_secretsmanager_secret.langfuse_public_key.id
  secret_string = var.LANGFUSE_PUBLIC_KEY
}

resource "aws_secretsmanager_secret_version" "langfuse_secret_key_value" {
  count         = var.LANGFUSE_SECRET_KEY != "" ? 1 : 0
  secret_id     = aws_secretsmanager_secret.langfuse_secret_key.id
  secret_string = var.LANGFUSE_SECRET_KEY
}

resource "aws_secretsmanager_secret" "stripe_secret_key" {
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/stripe-secret-key"
  description = "Stripe secret API key"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

resource "aws_secretsmanager_secret" "stripe_webhook_secret" {
  count                   = var.RETIRE_STRIPE_WEBHOOK_SECRET_NAME == "" ? 1 : 0
  recovery_window_in_days = 30
  #checkov:skip=CKV2_AWS_57 reason: Rotation requires a Lambda; handled manually for now.
  name        = "${local.secrets_prefix}/stripe-webhook-secret"
  description = "Stripe webhook signing secret"
  kms_key_id  = aws_kms_key.app_general.arn
  tags        = local.secrets_tags
}

data "aws_iam_policy_document" "ecs_secrets_policy" {
  statement {
    effect = "Allow"
    actions = [
      "secretsmanager:GetSecretValue"
    ]
    resources = compact([
      aws_secretsmanager_secret.discord_bot_token.arn,
      local.discord_client_secret_arn,
      aws_secretsmanager_secret.oauth_secret.arn,
      aws_secretsmanager_secret.notion_client_secret.arn,
      aws_secretsmanager_secret.openai_api_key.arn,
      aws_secretsmanager_secret.deepgram_api_key.arn,
      aws_secretsmanager_secret.langfuse_public_key.arn,
      aws_secretsmanager_secret.langfuse_secret_key.arn,
      aws_secretsmanager_secret.stripe_secret_key.arn,
      local.stripe_webhook_secret_arn,
    ])
  }
}

resource "aws_iam_policy" "ecs_task_secrets_policy" {
  name   = "${local.name_prefix}-ecs-task-secrets"
  policy = data.aws_iam_policy_document.ecs_secrets_policy.json
}

resource "aws_iam_role_policy_attachment" "ecs_task_exec_secrets_policy" {
  role       = aws_iam_role.ecs_task_execution_role.name
  policy_arn = aws_iam_policy.ecs_task_secrets_policy.arn
}

output "secrets_manager_arns" {
  description = "Secrets Manager ARNs for application secrets"
  value = {
    discord_bot_token     = aws_secretsmanager_secret.discord_bot_token.arn
    discord_client_secret = local.discord_client_secret_arn
    oauth_secret          = aws_secretsmanager_secret.oauth_secret.arn
    notion_client_secret  = aws_secretsmanager_secret.notion_client_secret.arn
    openai_api_key        = aws_secretsmanager_secret.openai_api_key.arn
    deepgram_api_key      = aws_secretsmanager_secret.deepgram_api_key.arn
    langfuse_public_key   = aws_secretsmanager_secret.langfuse_public_key.arn
    langfuse_secret_key   = aws_secretsmanager_secret.langfuse_secret_key.arn
    stripe_secret_key     = aws_secretsmanager_secret.stripe_secret_key.arn
    stripe_webhook_secret = local.stripe_webhook_secret_arn
  }
}
