data "aws_iam_openid_connect_provider" "github_deploy" {
  count = var.environment == "sandbox" ? 1 : 0
  arn   = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com"
}

data "github_organization" "deployment_owner" {
  count        = var.environment == "sandbox" ? 1 : 0
  name         = var.github_owner
  summary_only = true
}

resource "aws_iam_role" "sandbox_deploy" {
  count                = var.environment == "sandbox" ? 1 : 0
  name                 = "${local.name_prefix}-github-deploy"
  max_session_duration = 10800
  assume_role_policy = jsonencode({
    Version = "2012-10-17",
    Statement = [
      for environment in ["sandbox", "sandbox-deploy"] :
      {
        Sid    = environment == "sandbox" ? "ChronoteSandboxGitHubOIDC" : "ChronoteSandboxDeployWorkflow",
        Effect = "Allow",
        Principal = {
          Federated = data.aws_iam_openid_connect_provider.github_deploy[0].arn
        },
        Action = "sts:AssumeRoleWithWebIdentity",
        Condition = {
          StringEquals = merge({
            "token.actions.githubusercontent.com:aud"                 = "sts.amazonaws.com",
            "token.actions.githubusercontent.com:sub"                 = "repo:${var.github_owner}/${var.github_repository}:environment:${environment}",
            "token.actions.githubusercontent.com:repository_id"       = tostring(data.github_repository.repo.repo_id),
            "token.actions.githubusercontent.com:repository_owner_id" = data.github_organization.deployment_owner[0].id
            }, environment == "sandbox-deploy" ? {
            "token.actions.githubusercontent.com:workflow" = "Meeting Notes Bot Deploy (Sandbox)"
          } : {}),
          StringLike = {
            "token.actions.githubusercontent.com:ref" = [
              "refs/heads/master",
              "refs/heads/codex/*"
            ]
          }
        }
      }
    ]
  })
  lifecycle {
    precondition {
      condition     = var.github_environment == "sandbox" && (var.ENABLE_API_ALB && var.API_DOMAIN != "" && (var.API_CERT_ARN != "" || var.HOSTED_ZONE_NAME != ""))
      error_message = "Sandbox deployment requires the sandbox GitHub environment and HTTPS deployment routing."
    }
  }
}

resource "aws_iam_role_policy" "sandbox_deploy" {
  count = var.environment == "sandbox" ? 1 : 0
  name  = "${local.name_prefix}-backend-deploy"
  role  = aws_iam_role.sandbox_deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17",
    Statement = concat([
      {
        Sid    = "SandboxService",
        Effect = "Allow",
        Action = [
          "ecs:DescribeServices",
          "ecs:UpdateService"
        ],
        Resource = aws_ecs_service.app_service.id,
        Condition = {
          ArnLikeIfExists = {
            "ecs:task-definition" = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${aws_ecs_task_definition.app_task.family}:*"
          }
        }
      },
      {
        Sid    = "SandboxTaskMetadata",
        Effect = "Allow",
        Action = [
          "ecs:DescribeTasks",
          "ecs:GetTaskProtection"
        ],
        Resource = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.main.name}/*"
      },
      {
        Sid    = "SandboxTaskInventory",
        Effect = "Allow",
        Action = [
          "ecs:ListTasks"
        ],
        Resource = "*",
        Condition = {
          ArnEquals = {
            "ecs:cluster" = aws_ecs_cluster.main.arn
          }
        }
      },
      {
        Sid    = "SandboxTaskDefinitionRegistration",
        Effect = "Allow",
        Action = [
          "ecs:RegisterTaskDefinition",
          "ecs:TagResource"
        ],
        Resource = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${aws_ecs_task_definition.app_task.family}:*"
      },
      {
        Sid    = "DefinitionDiscoveryInRegion",
        Effect = "Allow",
        Action = [
          "ecs:ListTaskDefinitions",
          "ecs:DescribeTaskDefinition"
        ],
        Resource = "*",
        Condition = {
          StringEquals = {
            "aws:RequestedRegion" = var.aws_region
          }
        }
      },
      {
        Sid    = "SandboxImagePublish",
        Effect = "Allow",
        Action = [
          "ecr:DescribeImages",
          "ecr:BatchCheckLayerAvailability",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:PutImage",
          "ecr:BatchGetImage"
        ],
        Resource = aws_ecr_repository.app_ecr_repo.arn
      },
      {
        Sid    = "RegistryAuthenticationInRegion",
        Effect = "Allow",
        Action = [
          "ecr:GetAuthorizationToken"
        ],
        Resource = "*",
        Condition = {
          StringEquals = {
            "aws:RequestedRegion" = var.aws_region
          }
        }
      },
      {
        Sid    = "PassOnlySandboxRuntimeRoles",
        Effect = "Allow",
        Action = [
          "iam:PassRole"
        ],
        Resource = [
          aws_iam_role.ecs_task_app_role.arn,
          aws_iam_role.ecs_task_execution_role.arn
        ],
        Condition = {
          StringEquals = {
            "iam:PassedToService" = "ecs-tasks.amazonaws.com"
          }
        }
      },
      {
        Sid    = "DeploymentControlProtocol",
        Effect = "Allow",
        # deploy.cjs reads the worker registry and nothing else.
        Action   = ["dynamodb:Query"],
        Resource = aws_dynamodb_table.deployment_control_table.arn
      },
      {
        Sid    = "ExistingTableKeysThroughDynamoDB",
        Effect = "Allow",
        Action = [
          "kms:Decrypt"
        ],
        Resource = aws_kms_key.app_general.arn,
        Condition = {
          StringEquals = {
            "kms:ViaService"                                  = "dynamodb.${var.aws_region}.amazonaws.com",
            "kms:CallerAccount"                               = data.aws_caller_identity.current.account_id,
            "kms:EncryptionContext:aws:dynamodb:subscriberId" = data.aws_caller_identity.current.account_id,
            "kms:EncryptionContext:aws:dynamodb:tableName"    = aws_dynamodb_table.deployment_control_table.name
          }
        }
      },
      {
        Sid    = "SecretVersionMetadataOnly",
        Effect = "Allow",
        Action = [
          "secretsmanager:ListSecretVersionIds"
        ],
        Resource = [
          aws_secretsmanager_secret.discord_bot_token.arn,
          aws_secretsmanager_secret.discord_client_secret.arn,
          aws_secretsmanager_secret.oauth_secret.arn,
          aws_secretsmanager_secret.openai_api_key.arn,
          aws_secretsmanager_secret.langfuse_public_key.arn,
          aws_secretsmanager_secret.langfuse_secret_key.arn,
          aws_secretsmanager_secret.stripe_secret_key.arn,
          aws_secretsmanager_secret.stripe_webhook_secret.arn
        ]
      },
      {
        # PutMetricData supports no resource ARNs; the namespace condition scopes it.
        Sid      = "DeployDrainTimeoutMetric",
        Effect   = "Allow",
        Action   = ["cloudwatch:PutMetricData"],
        Resource = "*",
        Condition = {
          StringEquals = {
            "cloudwatch:namespace" = "${local.name_prefix}/Deploy"
          }
        }
      }
      ], var.ENABLE_DEPLOY_RETIRE ? [
      {
        Sid      = "RetireOlderTasks",
        Effect   = "Allow",
        Action   = ["ecs:StopTask"],
        Resource = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.main.name}/*"
      }
    ] : [])
  })
}

resource "aws_iam_role_policy_attachment" "sandbox_deploy_routing" {
  count      = var.environment == "sandbox" ? 1 : 0
  role       = aws_iam_role.sandbox_deploy[0].name
  policy_arn = aws_iam_policy.deployment_routing[0].arn
}

resource "github_actions_environment_variable" "sandbox_deploy_role" {
  count         = var.environment == "sandbox" ? 1 : 0
  repository    = data.github_repository.repo.name
  environment   = github_repository_environment.repo_env.environment
  variable_name = "SANDBOX_BACKEND_DEPLOY_ROLE_ARN"
  value         = aws_iam_role.sandbox_deploy[0].arn
}

resource "github_actions_environment_variable" "sandbox_deploy_account" {
  count         = var.environment == "sandbox" ? 1 : 0
  repository    = data.github_repository.repo.name
  environment   = github_repository_environment.repo_env.environment
  variable_name = "AWS_ACCOUNT_ID"
  value         = data.aws_caller_identity.current.account_id
}

# Sandbox deploys have standing approval. Keep Terraform's inputs and review
# rules in the existing sandbox environment.
resource "github_repository_environment" "sandbox_deploy" {
  count             = var.environment == "sandbox" ? 1 : 0
  repository        = data.github_repository.repo.name
  environment       = "sandbox-deploy"
  can_admins_bypass = false

  deployment_branch_policy {
    protected_branches     = false
    custom_branch_policies = true
  }
}

resource "github_repository_environment_deployment_policy" "sandbox_deploy_branch" {
  for_each       = var.environment == "sandbox" ? toset(["master", "codex/*"]) : toset([])
  repository     = data.github_repository.repo.name
  environment    = github_repository_environment.sandbox_deploy[0].environment
  branch_pattern = each.value
}

locals {
  sandbox_deploy_optional_variables = {
    DOCS_SITE_URL           = var.DOCS_SITE_URL
    DOCS_ALGOLIA_APP_ID     = var.DOCS_ALGOLIA_APP_ID
    DOCS_ALGOLIA_API_KEY    = var.DOCS_ALGOLIA_API_KEY
    DOCS_ALGOLIA_INDEX_NAME = var.DOCS_ALGOLIA_INDEX_NAME
    VITE_POSTHOG_KEY        = var.POSTHOG_KEY
  }
  sandbox_deploy_variables = var.environment == "sandbox" ? merge({
    AWS_ACCOUNT_ID                  = data.aws_caller_identity.current.account_id
    AWS_REGION                      = var.aws_region
    DOCS_BUCKET                     = aws_s3_bucket.docs.bucket
    DOCS_DISTRIBUTION_ID            = aws_cloudfront_distribution.docs.id
    ECR_REPOSITORY                  = aws_ecr_repository.app_ecr_repo.name
    ECS_CLUSTER                     = aws_ecs_cluster.main.name
    ECS_LOG_GROUP                   = aws_cloudwatch_log_group.app_log_group.name
    ECS_SERVICE                     = aws_ecs_service.app_service.name
    ECS_TASK_FAMILY                 = aws_ecs_task_definition.app_task.family
    FRONTEND_BUCKET                 = aws_s3_bucket.frontend.bucket
    FRONTEND_DISTRIBUTION_ID        = aws_cloudfront_distribution.frontend.id
    SANDBOX_BACKEND_DEPLOY_ROLE_ARN = aws_iam_role.sandbox_deploy[0].arn
    SECRETS_PREFIX                  = local.name_prefix
    VITE_API_BASE_URL               = local.api_base_url
    VITE_POSTHOG_HOST               = "https://e.chronote.gg"
  }, { for name, value in local.sandbox_deploy_optional_variables : name => value if value != "" }) : {}
}

resource "github_actions_environment_variable" "sandbox_deploy_config" {
  for_each      = local.sandbox_deploy_variables
  repository    = data.github_repository.repo.name
  environment   = github_repository_environment.sandbox_deploy[0].environment
  variable_name = each.key
  value         = each.value
}

output "sandbox_backend_deploy_role_arn" {
  value = var.environment == "sandbox" ? aws_iam_role.sandbox_deploy[0].arn : ""
}
