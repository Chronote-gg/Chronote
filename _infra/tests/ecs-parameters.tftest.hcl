mock_provider "aws" {
  override_during = plan
  mock_resource "aws_ecs_service" {
    defaults = { id = "arn:aws:ecs:us-east-1:123456789012:service/meeting-notes-prod-bot-cluster/meeting-notes-prod-bot-service" }
  }
  mock_resource "aws_ecs_cluster" {
    defaults = { arn = "arn:aws:ecs:us-east-1:123456789012:cluster/meeting-notes-prod-bot-cluster" }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/mock-table" }
  }
  mock_resource "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::123456789012:policy/mock-policy" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { arn = "arn:aws:ecr:us-east-1:123456789012:repository/mock-repository", repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/test" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:mock-secret-123456" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:listener/app/mock/1234567890123456/1234567890123456" }
  }
  mock_data "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/test/1234567890123456" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/test/1234567890123456" }
  }
  mock_resource "aws_appconfig_application" {
    defaults = { id = "app1234", arn = "arn:aws:appconfig:us-east-1:123456789012:application/app1234" }
  }
  mock_resource "aws_appconfig_configuration_profile" {
    defaults = { configuration_profile_id = "prf1234", arn = "arn:aws:appconfig:us-east-1:123456789012:application/app1234/configurationprofile/prf1234" }
  }
  mock_resource "aws_appconfig_environment" {
    defaults = { environment_id = "env1234", arn = "arn:aws:appconfig:us-east-1:123456789012:application/app1234/environment/env1234" }
  }
  mock_resource "aws_appconfig_deployment_strategy" {
    defaults = { id = "str1234", arn = "arn:aws:appconfig:us-east-1:123456789012:deploymentstrategy/str1234" }
  }

  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/test-role" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111" }
  }
}
mock_provider "github" {
  mock_data "github_repository" {
    defaults = { repo_id = 12345, name = "Chronote" }
  }
  mock_data "github_organization" {
    defaults = { id = "67890" }
  }
}
mock_provider "grafana" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  GITHUB_TOKEN       = "mock"
  DISCORD_CLIENT_ID  = "mock"
  ENABLE_ELASTICACHE = false
  ENABLE_API_ALB     = true
  API_DOMAIN         = "sandbox.example.test"
  API_CERT_ARN       = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111"
}

override_resource {
  target          = aws_secretsmanager_secret.discord_client_secret
  override_during = plan
  values          = { arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:mock-discord-123456" }
}

override_resource {
  target          = aws_secretsmanager_secret.stripe_webhook_secret
  override_during = plan
  values          = { arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:mock-stripe-123456" }
}

run "no_parameter_access_by_default" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task, aws_iam_role_policy.ecs_parameter_reads, aws_iam_role_policy.production_deploy, aws_iam_role_policy.sandbox_deploy] }
  assert {
    condition     = length(aws_iam_role_policy.ecs_parameter_reads) == 0 && length(local.deploy_parameter_metadata) == 0 && length(local.deploy_secret_arns) == 8
    error_message = "Defaults must keep all eight preflight checks and skip SSM permissions."
  }
  assert {
    condition     = alltrue([for ref in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].secrets : startswith(ref.valueFrom, "arn:aws:secretsmanager:")])
    error_message = "Every default task secret must keep its Secrets Manager reference."
  }
}

run "prepare_or_rollback_keeps_both_read_permissions" {
  command = plan
  variables { ECS_DISCORD_CLIENT_SECRET_SOURCE = "prepare" }
  plan_options { target = [aws_ecs_task_definition.app_task, aws_iam_role_policy.ecs_parameter_reads, aws_iam_role_policy.production_deploy, aws_iam_role_policy.sandbox_deploy] }
  assert {
    condition = aws_iam_role_policy.ecs_parameter_reads[0].role == aws_iam_role.ecs_task_execution_role.name && jsondecode(aws_iam_role_policy.ecs_parameter_reads[0].policy).Statement == [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameters"]
      Resource = ["arn:aws:ssm:us-east-1:123456789012:parameter/meeting-notes-prod/discord-client-secret"]
      Condition = { StringEquals = {
        "aws:ResourceTag/Project"     = "meeting-notes-discord-bot"
        "aws:ResourceTag/Environment" = "prod"
      } }
    }]
    error_message = "The execution role should read only the selected parameter with ownership tags."
  }
  assert {
    condition     = length(local.deploy_secret_arns) == 8 && alltrue([for ref in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].secrets : startswith(ref.valueFrom, "arn:aws:secretsmanager:")])
    error_message = "Preparation and rollback must keep all original Secrets Manager references."
  }
}

run "switch_only_stripe_in_sandbox" {
  command = plan
  variables {
    environment                      = "sandbox"
    github_environment               = "sandbox"
    ECS_STRIPE_WEBHOOK_SECRET_SOURCE = "ssm"
  }
  plan_options { target = [aws_ecs_task_definition.app_task, aws_iam_role_policy.ecs_parameter_reads, aws_iam_role_policy.production_deploy, aws_iam_role_policy.sandbox_deploy] }
  assert {
    condition = { for ref in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].secrets : ref.name => ref.valueFrom if !startswith(ref.valueFrom, "arn:aws:secretsmanager:") } == {
      STRIPE_WEBHOOK_SECRET = format("arn:aws:ssm:%s:%s:parameter/meeting-notes-sandbox/stripe-webhook-secret", var.aws_region, data.aws_caller_identity.current.account_id)
    }
    error_message = "Only the Stripe webhook reader may switch to the Sandbox parameter."
  }
  assert {
    condition     = length(aws_secretsmanager_secret.stripe_webhook_secret) == 1 && length(local.deploy_secret_arns) == 8 && one([for s in jsondecode(aws_iam_role_policy.sandbox_deploy[0].policy).Statement : s if s.Sid == "ParameterMetadataOnly"]) == { Sid = "ParameterMetadataOnly", Effect = "Allow", Action = ["ssm:ListTagsForResource"], Resource = ["arn:aws:ssm:us-east-1:123456789012:parameter/meeting-notes-sandbox/stripe-webhook-secret"] }
    error_message = "Keep the rollback source and grant only a metadata preflight to the deployer."
  }
}

run "retire_only_the_confirmed_source" {
  command = plan
  variables {
    ECS_DISCORD_CLIENT_SECRET_SOURCE  = "ssm"
    ECS_STRIPE_WEBHOOK_SECRET_SOURCE  = "ssm"
    RETIRE_DISCORD_CLIENT_SECRET_NAME = join("/", ["meeting-notes-prod", "discord-client-secret"])
  }
  plan_options { target = [aws_ecs_task_definition.app_task, aws_iam_role_policy.ecs_parameter_reads, aws_iam_role_policy.production_deploy, aws_iam_role_policy.sandbox_deploy] }
  assert {
    condition     = length(aws_secretsmanager_secret.discord_client_secret) == 0 && length(aws_secretsmanager_secret.stripe_webhook_secret) == 1 && length(local.deploy_secret_arns) == 7
    error_message = "Retirement must leave the other credential intact and exclude only the retired source."
  }
  assert {
    condition = alltrue([
      for statement in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement :
      !contains(statement.Action, "ssm:GetParameters") && !contains(statement.Action, "ssm:GetParameter") &&
      (statement.Sid != "SecretVersionMetadataOnly" || !strcontains(jsonencode(statement.Resource), "mock-discord-123456"))
    ])
    error_message = "Production deployment must never read parameter values or require the retired secret."
  }
  assert {
    condition = { for ref in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].secrets : ref.name => ref.valueFrom if !startswith(ref.valueFrom, "arn:aws:secretsmanager:") } == {
      DISCORD_CLIENT_SECRET = format("arn:aws:ssm:%s:%s:parameter/meeting-notes-prod/discord-client-secret", var.aws_region, data.aws_caller_identity.current.account_id)
      STRIPE_WEBHOOK_SECRET = format("arn:aws:ssm:%s:%s:parameter/meeting-notes-prod/stripe-webhook-secret", var.aws_region, data.aws_caller_identity.current.account_id)
    }
    error_message = "Both selected readers must survive retirement using the exact same-account parameters."
  }
}

run "reject_unreviewed_parameter_scope" {
  command = plan
  variables {
    ECS_STRIPE_WEBHOOK_SECRET_SOURCE = "prepare"
    project_name                     = "other-project"
  }
  plan_options { target = [aws_iam_role_policy.ecs_parameter_reads] }
  expect_failures = [aws_iam_role_policy.ecs_parameter_reads]
}

run "reject_unknown_source" {
  command = plan
  variables { ECS_DISCORD_CLIENT_SECRET_SOURCE = "arbitrary-arn" }
  plan_options { target = [aws_iam_role_policy.ecs_parameter_reads] }
  expect_failures = [var.ECS_DISCORD_CLIENT_SECRET_SOURCE]
}

run "reject_cross_environment_retirement" {
  command = plan
  variables {
    ECS_STRIPE_WEBHOOK_SECRET_SOURCE  = "ssm"
    RETIRE_STRIPE_WEBHOOK_SECRET_NAME = join("/", ["meeting-notes-sandbox", "stripe-webhook-secret"])
  }
  plan_options { target = [aws_secretsmanager_secret.stripe_webhook_secret] }
  expect_failures = [var.RETIRE_STRIPE_WEBHOOK_SECRET_NAME]
}

run "reject_retirement_during_rollback" {
  command = plan
  variables {
    ECS_DISCORD_CLIENT_SECRET_SOURCE  = "prepare"
    RETIRE_DISCORD_CLIENT_SECRET_NAME = join("/", ["meeting-notes-prod", "discord-client-secret"])
  }
  plan_options { target = [aws_secretsmanager_secret.discord_client_secret] }
  expect_failures = [var.RETIRE_DISCORD_CLIENT_SECRET_NAME]
}
