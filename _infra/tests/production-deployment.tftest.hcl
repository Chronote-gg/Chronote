override_resource {
  target          = aws_dynamodb_table.active_meeting_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/active_meeting_table" }
}
override_resource {
  target          = aws_dynamodb_table.meeting_history_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/meeting_history_table" }
}
override_resource {
  target          = aws_dynamodb_table.meeting_control_command_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/meeting_control_command_table" }
}
override_resource {
  target          = aws_dynamodb_table.personal_media_upload_job_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/personal_media_upload_job_table" }
}
override_resource {
  target          = aws_dynamodb_table.personal_recording_segment_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/personal_recording_segment_table" }
}
override_resource {
  target          = aws_dynamodb_table.guild_subscription_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/guild_subscription_table" }
}
override_resource {
  target          = aws_dynamodb_table.stripe_webhook_event_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/stripe_webhook_event_table" }
}
override_resource {
  target          = aws_dynamodb_table.payment_transaction_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/payment_transaction_table" }
}
override_resource {
  target          = aws_dynamodb_table.deployment_control_table
  override_during = plan
  values          = { arn = "arn:aws:dynamodb:us-east-1:123456789012:table/deployment_control_table" }
}
override_resource {
  target          = aws_iam_role.ecs_task_app_role
  override_during = plan
  values          = { arn = "arn:aws:iam::123456789012:role/ecs_task_app_role" }
}
override_resource {
  target          = aws_iam_role.ecs_task_execution_role
  override_during = plan
  values          = { arn = "arn:aws:iam::123456789012:role/ecs_task_execution_role" }
}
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
    defaults = { arn = "arn:aws:ecr:us-east-1:123456789012:repository/mock-repository" }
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

run "production_identity_and_permissions" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.production_deploy, aws_iam_role_policy.production_exec_channels, aws_iam_role_policy_attachment.production_deploy_routing, github_actions_environment_variable.production_deploy_role, github_actions_environment_variable.production_deploy_account, github_repository_environment_deployment_policy.production_deploy_master, github_actions_environment_variable.production_deploy]
  }
  variables {
    environment        = "prod"
    github_environment = "production"
  }
  assert {
    condition     = aws_iam_role.production_deploy[0].max_session_duration == 18000
    error_message = "The Production deployment role must support the five-hour drain session."
  }
  assert {
    condition     = !contains(one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Action if s.Sid == "ProductionImagePublish"]), "ecr:GetDownloadUrlForLayer")
    error_message = "Default x86 deployments must retain the existing ECR grants."
  }
  assert {
    condition     = jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Principal.Federated == "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
    error_message = "Trust must bind the provider in the deployment account."
  }
  assert {
    condition = sort(keys(jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals)) == sort([
      "token.actions.githubusercontent.com:aud",
      "token.actions.githubusercontent.com:sub",
      "token.actions.githubusercontent.com:repository_id",
      "token.actions.githubusercontent.com:repository_owner_id",
      "token.actions.githubusercontent.com:ref",
      "token.actions.githubusercontent.com:workflow",
      ]) && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:aud"] == "sts.amazonaws.com" && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"] == [
      "repo:Chronote-gg/Chronote:environment:production",
      "repo:Chronote-gg/Chronote:environment:production-deploy",
    ] && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:repository_id"] == "12345" && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:repository_owner_id"] == "67890" && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:ref"] == "refs/heads/master" && jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:workflow"] == "Meeting Notes Bot Deploy"
    error_message = "Only the exact repository, owner, deploy workflow, production or production-deploy environment and master ref may assume."
  }
  assert {
    condition     = github_repository_environment.production_deploy[0].environment == "production-deploy" && github_repository_environment.production_deploy[0].can_admins_bypass == false && length(github_repository_environment.production_deploy[0].reviewers) == 0 && github_repository_environment.production_deploy[0].deployment_branch_policy[0].custom_branch_policies && !github_repository_environment.production_deploy[0].deployment_branch_policy[0].protected_branches && github_repository_environment_deployment_policy.production_deploy_master[0].branch_pattern == "master"
    error_message = "production-deploy must have no reviewers, no admin bypass and only master."
  }
  assert {
    condition     = sort(keys(github_actions_environment_variable.production_deploy)) == sort(["AWS_REGION", "AWS_ACCOUNT_ID", "ECR_REPOSITORY", "ECS_CLUSTER", "ECS_SERVICE", "ECS_TASK_FAMILY", "SECRETS_PREFIX", "FRONTEND_BUCKET", "FRONTEND_DISTRIBUTION_ID", "DOCS_BUCKET", "DOCS_DISTRIBUTION_ID", "VITE_API_BASE_URL", "ECS_LOG_GROUP", "PRODUCTION_BACKEND_DEPLOY_ROLE_ARN"]) && alltrue([for v in values(github_actions_environment_variable.production_deploy) : v.environment == "production-deploy"]) && github_actions_environment_variable.production_deploy["ECS_SERVICE"].value == "meeting-notes-prod-bot-service"
    error_message = "production-deploy must carry the Terraform-managed deploy variables."
  }
  assert {
    condition     = alltrue([for claim in ["repo:Chronote-gg/Chronote:environment:sandbox", "repo:foreign/Chronote:environment:production", "repo:Chronote-gg/Chronote:ref:refs/heads/master"] : !contains(jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"], claim)]) && alltrue([for ref in ["refs/heads/codex/repair", "refs/tags/master", "refs/heads/main"] : ref != jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:ref"]])
    error_message = "Foreign environments, repositories, topic branches and tags must fail exact trust."
  }
  assert {
    condition     = length(jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement) == 1 && keys(jsondecode(aws_iam_role.production_deploy[0].assume_role_policy).Statement[0].Condition) == ["StringEquals"]
    error_message = "No alternative or wildcard production trust is allowed."
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "ProductionService"]) == "arn:aws:ecs:us-east-1:123456789012:service/meeting-notes-prod-bot-cluster/meeting-notes-prod-bot-service"
    error_message = "Service writes must bind only the existing service."
  }
  assert {
    condition     = toset(one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "PassOnlyProductionRuntimeRoles"])) == toset([aws_iam_role.ecs_task_app_role.arn, "arn:aws:iam::123456789012:role/meeting-notes-prod-ecs-task-exec-role"]) && one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Condition.StringEquals["iam:PassedToService"] if s.Sid == "PassOnlyProductionRuntimeRoles"]) == "ecs-tasks.amazonaws.com"
    error_message = "PassRole must bind only the two existing ECS roles and ECS tasks."
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "DeploymentControlProtocol"]) == aws_dynamodb_table.deployment_control_table.arn
    error_message = "Receipts must reuse the existing deployment control table."
  }
  assert {
    condition     = jsondecode(aws_iam_policy.deployment_routing[0].policy).Statement[0].Resource == [aws_lb_listener.api_https[0].arn] && aws_iam_role_policy_attachment.production_deploy_routing[0].policy_arn == aws_iam_policy.deployment_routing[0].arn
    error_message = "Routing must reuse the policy for the exact existing HTTPS listener."
  }
  assert {
    condition     = aws_iam_role_policy.production_exec_channels[0].role == aws_iam_role.ecs_task_app_role.id && toset(jsondecode(aws_iam_role_policy.production_exec_channels[0].policy).Statement[0].Action) == toset(["ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel"]) && jsondecode(aws_iam_role_policy.production_exec_channels[0].policy).Statement[0].Resource == "*"
    error_message = "Only the four resource-unscopable channel actions belong on the runtime role."
  }
  assert {
    condition     = github_actions_environment_variable.production_deploy_role[0].variable_name == "PRODUCTION_BACKEND_DEPLOY_ROLE_ARN" && github_actions_environment_variable.production_deploy_role[0].value == aws_iam_role.production_deploy[0].arn && github_actions_environment_variable.production_deploy_account[0].value == "123456789012"
    error_message = "Actions variables must expose the exact production role and account."
  }
}
# The runtime Plan scope targets these policies without the serving service or task definition.
run "constructed_runtime_names_match_serving_resources" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.production_deploy, aws_ecs_service.app_service, aws_ecr_repository.app_ecr_repo, aws_iam_role.ecs_task_execution_role, aws_iam_policy.kms_app_policy, aws_iam_policy.transcripts_s3_policy, aws_iam_policy.appconfig_access_policy, aws_iam_policy.bedrock_data_automation_policy, aws_iam_policy.bedrock_s3_policy]
  }
  variables {
    environment        = "prod"
    github_environment = "production"
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "ProductionService"]) == "arn:aws:ecs:us-east-1:123456789012:service/${aws_ecs_cluster.main.name}/${aws_ecs_service.app_service.name}" && one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "ProductionTaskDefinitionRegistration"]) == "arn:aws:ecs:us-east-1:123456789012:task-definition/${aws_ecs_task_definition.app_task.family}:*"
    error_message = "Constructed service and task family ARNs must name the serving resources."
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "ProductionImagePublish"]) == "arn:aws:ecr:us-east-1:123456789012:repository/${aws_ecr_repository.app_ecr_repo.name}"
    error_message = "The constructed repository name must match the serving repository."
  }
  assert {
    condition     = contains(one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "PassOnlyProductionRuntimeRoles"]), "arn:aws:iam::123456789012:role/${aws_iam_role.ecs_task_execution_role.name}")
    error_message = "The constructed execution role ARN must name the existing role."
  }
}
run "runtime_scope_never_reads_serving_service_or_task_definition" {
  command = plan
  plan_options {
    target = [
      aws_iam_role.production_deploy[0],
      aws_iam_role_policy.production_deploy[0],
      aws_iam_role_policy_attachment.production_deploy_routing[0],
      aws_iam_policy.site_publishing[0],
      aws_iam_role_policy_attachment.site_publishing[0],
      aws_iam_role_policy.production_exec_channels[0],
      aws_iam_policy.dynamodb_access_policy,
      aws_dynamodb_table.guild_subscription_table,
      aws_iam_role.production_introduction["prompt-guard"],
      aws_iam_role_policy.production_prompt_guard[0],
      aws_lb_target_group.api_tg[0],
      aws_lb_target_group.api_spare_tg[0],
      github_repository_environment.production_deploy[0],
      github_repository_environment_deployment_policy.production_deploy_master[0],
      github_actions_environment_variable.production_deploy
    ]
  }
  variables {
    environment                         = "prod"
    github_environment                  = "production"
    enable_production_prompt_guard_role = true
    frontend_distribution_id            = "EPRODFRONTEND"
    docs_distribution_id                = "EPRODDOCS"
  }
  override_resource {
    target          = aws_cloudfront_distribution.frontend
    override_during = plan
    values          = { id = "should-not-be-read", arn = "should-not-be-read" }
  }
  override_resource {
    target          = aws_cloudfront_distribution.docs
    override_during = plan
    values          = { id = "should-not-be-read", arn = "should-not-be-read" }
  }
  override_resource {
    target          = aws_s3_bucket.frontend
    override_during = plan
    values          = { arn = "arn:aws:s3:::meeting-notes-prod-frontend-123456789012" }
  }
  override_resource {
    target          = aws_s3_bucket.docs
    override_during = plan
    values          = { arn = "arn:aws:s3:::meeting-notes-prod-docs-123456789012" }
  }
  override_resource {
    target          = aws_cloudfront_function.frontend_route_rewrite
    override_during = plan
    values          = { arn = "should-not-be-read" }
  }
  override_resource {
    target          = aws_cloudfront_response_headers_policy.crawler_noindex
    override_during = plan
    values          = { id = "should-not-be-read" }
  }
  override_resource {
    target          = aws_ecs_service.app_service
    override_during = plan
    values          = { id = "should-not-be-read", name = "should-not-be-read" }
  }
  override_resource {
    target          = aws_ecs_task_definition.app_task
    override_during = plan
    values          = { family = "should-not-be-read", container_definitions = "[{\"name\":\"should-not-be-read\"}]" }
  }
  assert {
    condition     = alltrue([for document in [aws_iam_role_policy.production_deploy[0].policy, aws_iam_role_policy.production_prompt_guard[0].policy, aws_iam_role.production_introduction["prompt-guard"].assume_role_policy, aws_iam_role.production_deploy[0].assume_role_policy] : !strcontains(document, "should-not-be-read")])
    error_message = "Runtime targets must not depend on the serving service or task definition."
  }
  assert {
    condition     = alltrue([for v in values(github_actions_environment_variable.production_deploy) : !strcontains(v.value, "should-not-be-read")]) && github_actions_environment_variable.production_deploy["FRONTEND_DISTRIBUTION_ID"].value == "EPRODFRONTEND"
    error_message = "Deploy variables must not read the serving service, task definition or distributions."
  }
  # A planned distribution would fail its ID postcondition against these overrides.
  assert {
    condition     = !strcontains(aws_iam_policy.site_publishing[0].policy, "should-not-be-read") && strcontains(aws_iam_policy.site_publishing[0].policy, "arn:aws:cloudfront::123456789012:distribution/EPRODFRONTEND")
    error_message = "Site publishing must grant by distribution ID without reading any CloudFront resource."
  }
  assert {
    condition     = aws_lb_target_group.api_tg[0].deregistration_delay == "5" && aws_lb_target_group.api_spare_tg[0].deregistration_delay == "5"
    error_message = "A draining serving task must stop within seconds so legacy cannot keep starting meetings."
  }
}
run "sandbox_does_not_adopt_production_authority" {
  command = plan
  plan_options {
    target = [aws_iam_role.production_deploy, aws_iam_role_policy.production_exec_channels]
  }
  variables {
    environment        = "sandbox"
    github_environment = "sandbox"
  }
  assert {
    condition     = length(aws_iam_role.production_deploy) == 0 && length(aws_iam_role_policy.production_exec_channels) == 0
    error_message = "Production role and runtime channels must not change Sandbox."
  }
}
run "production_refuses_foreign_github_environment" {
  command = plan
  plan_options {
    target = [aws_iam_role.production_deploy]
  }
  variables {
    environment        = "prod"
    github_environment = "sandbox"
  }
  expect_failures = [aws_iam_role.production_deploy]
}

run "release_images_are_never_selected_for_expiration" {
  command = plan
  plan_options {
    target = [aws_ecr_lifecycle_policy.app_ecr_repo_lifecycle_policy]
  }
  variables {
    environment        = "prod"
    github_environment = "production"
  }
  assert {
    condition     = alltrue([for rule in jsondecode(aws_ecr_lifecycle_policy.app_ecr_repo_lifecycle_policy.policy).rules : rule.selection.tagStatus == "untagged"])
    error_message = "ECR lifecycle rules must never select tagged release images for expiration."
  }
}

run "deploy_role_publishes_only_the_deploy_namespace_and_retires_only_when_enabled" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.production_deploy, aws_ecs_service.app_service]
  }
  variables {
    environment        = "prod"
    github_environment = "production"
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Condition.StringEquals["cloudwatch:namespace"] if s.Sid == "DeployDrainTimeoutMetric"]) == "meeting-notes-prod/Deploy"
    error_message = "PutMetricData must be bound to the Deploy namespace the deploy script publishes to."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s if contains(flatten([s.Action]), "ecs:StopTask")]) == 0
    error_message = "StopTask must be absent unless ENABLE_DEPLOY_RETIRE is set."
  }
  assert {
    condition     = aws_ecs_service.app_service.health_check_grace_period_seconds == 300
    error_message = "The grace period must equal the one deploy.cjs sets on every rollout."
  }
}

run "deploy_retire_grants_stop_task_on_cluster_tasks_only" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.production_deploy]
  }
  variables {
    environment          = "prod"
    github_environment   = "production"
    ENABLE_DEPLOY_RETIRE = true
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if s.Sid == "RetireOlderTasks"]) == "arn:aws:ecs:us-east-1:123456789012:task/${aws_ecs_cluster.main.name}/*"
    error_message = "StopTask must bind only this cluster's tasks."
  }
}

# The Sandbox role shares these statements; this file carries the mocks its policy needs.
run "sandbox_deploy_role_metric_and_retire_grants" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.sandbox_deploy]
  }
  variables {
    environment        = "sandbox"
    github_environment = "sandbox"
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.sandbox_deploy[0].policy).Statement : s.Condition.StringEquals["cloudwatch:namespace"] if s.Sid == "DeployDrainTimeoutMetric"]) == "meeting-notes-sandbox/Deploy"
    error_message = "PutMetricData must be bound to the Sandbox Deploy namespace."
  }
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.sandbox_deploy[0].policy).Statement : s if contains(flatten([s.Action]), "ecs:StopTask")]) == 0
    error_message = "StopTask must be absent unless ENABLE_DEPLOY_RETIRE is set."
  }
}

run "sandbox_deploy_retire_grants_stop_task_on_cluster_tasks_only" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.sandbox_deploy]
  }
  variables {
    environment          = "sandbox"
    github_environment   = "sandbox"
    ENABLE_DEPLOY_RETIRE = true
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.sandbox_deploy[0].policy).Statement : s.Resource if s.Sid == "RetireOlderTasks"]) == "arn:aws:ecs:us-east-1:123456789012:task/${aws_ecs_cluster.main.name}/*"
    error_message = "StopTask must bind only this cluster's tasks."
  }
}
run "production_deploy_mirrors_production_variables" {
  command = plan
  plan_options {
    target = [
      github_actions_environment_variable.production_deploy,
      github_actions_environment_variable.envvar_aws_region,
      github_actions_environment_variable.envvar_ecr_repository,
      github_actions_environment_variable.envvar_frontend_bucket,
      github_actions_environment_variable.envvar_frontend_distribution_id,
      github_actions_environment_variable.envvar_docs_bucket,
      github_actions_environment_variable.envvar_docs_distribution_id,
      github_actions_environment_variable.envvar_docs_site_url,
      github_actions_environment_variable.envvar_docs_algolia_app_id,
      github_actions_environment_variable.envvar_docs_algolia_api_key,
      github_actions_environment_variable.envvar_docs_algolia_index_name,
      github_actions_environment_variable.envvar_vite_api_base_url,
      github_actions_environment_variable.envvar_ecs_cluster,
      github_actions_environment_variable.envvar_ecs_service,
      github_actions_environment_variable.envvar_ecs_task_family,
      github_actions_environment_variable.envvar_ecs_log_group,
      github_actions_environment_variable.envvar_secrets_prefix,
      github_actions_environment_variable.production_deploy_role,
      github_actions_environment_variable.production_deploy_account,
    ]
  }
  variables {
    environment              = "prod"
    github_environment       = "production"
    frontend_distribution_id = "EPRODFRONTEND"
    docs_distribution_id     = "EPRODDOCS"
    DOCS_SITE_URL            = "https://docs.example.test"
    DOCS_ALGOLIA_APP_ID      = "APPID"
    DOCS_ALGOLIA_API_KEY     = "x"
    DOCS_ALGOLIA_INDEX_NAME  = "docs"
  }
  override_resource {
    target          = aws_cloudfront_distribution.frontend
    override_during = plan
    values          = { id = "EPRODFRONTEND" }
  }
  override_resource {
    target          = aws_cloudfront_distribution.docs
    override_during = plan
    values          = { id = "EPRODDOCS" }
  }
  assert {
    condition = {
      for v in values(github_actions_environment_variable.production_deploy) : v.variable_name => v.value
      } == {
      for v in concat(
        [
          github_actions_environment_variable.envvar_aws_region,
          github_actions_environment_variable.envvar_ecr_repository,
          github_actions_environment_variable.envvar_frontend_bucket,
          github_actions_environment_variable.envvar_frontend_distribution_id,
          github_actions_environment_variable.envvar_docs_bucket,
          github_actions_environment_variable.envvar_docs_distribution_id,
          github_actions_environment_variable.envvar_vite_api_base_url,
          github_actions_environment_variable.envvar_ecs_cluster,
          github_actions_environment_variable.envvar_ecs_service,
          github_actions_environment_variable.envvar_ecs_task_family,
          github_actions_environment_variable.envvar_ecs_log_group,
          github_actions_environment_variable.envvar_secrets_prefix,
        ],
        github_actions_environment_variable.envvar_docs_site_url,
        github_actions_environment_variable.envvar_docs_algolia_app_id,
        github_actions_environment_variable.envvar_docs_algolia_api_key,
        github_actions_environment_variable.envvar_docs_algolia_index_name,
        github_actions_environment_variable.production_deploy_role,
        github_actions_environment_variable.production_deploy_account,
      ) : v.variable_name => v.value
    }
    error_message = "production-deploy must carry exactly the production Terraform variables and values."
  }
}

run "alarm_delivery_check_identity_is_read_only" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.alarm_delivery_check, github_actions_variable.alarm_delivery_check_role]
  }
  override_resource {
    target          = aws_sns_topic.critical_alerts
    override_during = plan
    values          = { arn = "arn:aws:sns:us-east-1:123456789012:meeting-notes-prod-critical-alerts" }
  }
  variables {
    environment        = "prod"
    github_environment = "production"
    alert_email        = "alerts@example.com"
  }
  assert {
    condition     = aws_iam_role.alarm_delivery_check[0].name == "meeting-notes-prod-alarm-delivery-check" && jsondecode(aws_iam_role.alarm_delivery_check[0].assume_role_policy).Statement[0].Principal.Federated == "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" && length(jsondecode(aws_iam_role.alarm_delivery_check[0].assume_role_policy).Statement) == 1 && keys(jsondecode(aws_iam_role.alarm_delivery_check[0].assume_role_policy).Statement[0].Condition) == ["StringEquals"]
    error_message = "The check role must trust only the account's GitHub provider, with exact conditions."
  }
  assert {
    condition = jsondecode(aws_iam_role.alarm_delivery_check[0].assume_role_policy).Statement[0].Condition.StringEquals == {
      "token.actions.githubusercontent.com:aud"                 = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub"                 = "repo:Chronote-gg/Chronote:ref:refs/heads/master"
      "token.actions.githubusercontent.com:repository_id"       = "12345"
      "token.actions.githubusercontent.com:repository_owner_id" = "67890"
      "token.actions.githubusercontent.com:ref"                 = "refs/heads/master"
      "token.actions.githubusercontent.com:workflow"            = "Alarm Delivery Check"
    }
    error_message = "Only the Alarm Delivery Check workflow on master of this repository may assume the check role."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.alarm_delivery_check[0].policy).Statement == [
      { Sid = "AlarmHistoryAndTopicMetrics", Effect = "Allow", Action = ["cloudwatch:DescribeAlarmHistory", "cloudwatch:GetMetricStatistics"], Resource = "*" },
      { Sid = "CriticalTopicSubscriptions", Effect = "Allow", Action = ["sns:ListSubscriptionsByTopic"], Resource = "arn:aws:sns:us-east-1:123456789012:meeting-notes-prod-critical-alerts" },
    ]
    error_message = "The check role may only read alarm history, SNS metrics and the critical topic's subscriptions."
  }
  assert {
    condition     = output.alarm_delivery_check_role_arn == aws_iam_role.alarm_delivery_check[0].arn
    error_message = "The role ARN must be output for the repository variable."
  }
  assert {
    condition     = github_actions_variable.alarm_delivery_check_role[0].repository == "Chronote" && github_actions_variable.alarm_delivery_check_role[0].variable_name == "ALARM_DELIVERY_CHECK_ROLE_ARN" && github_actions_variable.alarm_delivery_check_role[0].value == aws_iam_role.alarm_delivery_check[0].arn
    error_message = "The repository variable the workflow reads must carry the check role's ARN."
  }
}

run "alarm_delivery_check_is_production_only" {
  command = plan
  plan_options {
    target = [aws_iam_role_policy.alarm_delivery_check, github_actions_variable.alarm_delivery_check_role]
  }
  variables {
    environment = "sandbox"
    alert_email = "alerts@example.com"
  }
  assert {
    condition     = length(aws_iam_role.alarm_delivery_check) == 0 && length(aws_iam_role_policy.alarm_delivery_check) == 0 && length(github_actions_variable.alarm_delivery_check_role) == 0
    error_message = "Only production gets the alarm delivery check role."
  }
}

run "finish_worker_release_is_scoped" {
  command = plan
  plan_options {
    target = [
      aws_iam_role_policy.finish_worker_release,
      github_actions_environment_variable.finish_worker_release,
      github_actions_environment_variable.finish_worker_versions,
    ]
  }
  variables {
    environment                   = "prod"
    github_environment            = "production"
    ENABLE_FINISH_WORKER_VERSIONS = true
    FINISH_WORKER_IMAGE_DIGEST    = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    STRIPE_SUCCESS_URL            = "https://example.test/success"
    STRIPE_CANCEL_URL             = "https://example.test/cancel"
  }
  override_resource {
    target          = module.recording_mix[0].aws_lambda_function.notes
    override_during = plan
    values          = { arn = "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-notes-finish" }
  }
  override_resource {
    target          = module.recording_mix[0].aws_lambda_function.renderer
    override_during = plan
    values          = { arn = "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-recording-mix" }
  }
  override_resource {
    target          = aws_kms_key.app_general
    override_during = plan
    values          = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-2222-4333-8444-555555555555" }
  }
  assert {
    condition = length(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement) == 6 && toset(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[0].Action) == toset([
      "lambda:GetFunction", "lambda:GetFunctionConfiguration", "lambda:InvokeFunction", "lambda:UpdateFunctionCode",
      ]) && toset(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[0].Resource) == toset([
      "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-notes-finish",
      "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-recording-mix",
    ])
    error_message = "The worker release restriction must allow code updates on exactly the two Production functions."
  }
  assert {
    condition     = toset(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[1].Action) == toset(["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]) && jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[1].Resource == aws_ecr_repository.app_ecr_repo.arn
    error_message = "The worker release can read image manifests and layers only from the application repository."
  }
  assert {
    condition = toset(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[3].Action) == toset([
      "lambda:GetFunction", "lambda:InvokeFunction",
      ]) && toset(jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[3].Resource) == toset([
      "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-notes-finish:*",
      "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-recording-mix:*",
    ])
    error_message = "The release can inspect and wake only qualified versions of the two finish workers."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[4] == jsondecode(jsonencode({
      Sid      = "CreateNotesImageEncryptionGrant"
      Effect   = "Allow"
      Action   = "kms:CreateGrant"
      Resource = aws_kms_key.app_general.arn
      Condition = {
        StringEquals = {
          "kms:ViaService"                               = "lambda.us-east-1.amazonaws.com"
          "kms:GrantConstraintType"                      = "EncryptionContextSubset"
          "kms:EncryptionContext:aws:lambda:FunctionArn" = "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-notes-finish"
        }
        Bool                        = { "kms:GrantIsForAWSResource" = "true" }
        "ForAllValues:StringEquals" = { "kms:GrantOperations" = ["GenerateDataKey"] }
      }
    }))
    error_message = "The deploy role may create only Lambda-forwarded data-key grants on the notes key with the exact notes encryption context."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.finish_worker_release[0].policy).Statement[5] == jsondecode(jsonencode({
      Sid      = "DecryptNotesImageUpdateContext"
      Effect   = "Allow"
      Action   = ["kms:Decrypt", "kms:GenerateDataKey"]
      Resource = aws_kms_key.app_general.arn
      Condition = {
        StringEquals = {
          "kms:ViaService"                               = "lambda.us-east-1.amazonaws.com"
          "kms:EncryptionContext:aws:lambda:FunctionArn" = "arn:aws:lambda:us-east-1:123456789012:function:meeting-notes-prod-notes-finish"
        }
      }
    }))
    error_message = "The deploy role may decrypt and generate data keys only for the exact notes function context through Lambda on the notes key."
  }
  assert {
    condition = toset(keys(github_actions_environment_variable.finish_worker_release)) == toset(["production", "production-deploy"]) && alltrue([
      for gate in values(github_actions_environment_variable.finish_worker_release) : gate.value == "meeting-notes-prod" && gate.variable_name == "FINISH_WORKER_DEPLOY_PREFIX"
    ])
    error_message = "Both authorized Production deploy environments must receive the worker release gate."
  }
  assert {
    condition = toset(keys(github_actions_environment_variable.finish_worker_versions)) == toset(["production", "production-deploy"]) && alltrue([
      for gate in values(github_actions_environment_variable.finish_worker_versions) : gate.value == "true" && gate.variable_name == "ENABLE_FINISH_WORKER_VERSIONS"
    ])
    error_message = "Finish-worker pinning must be enabled only for the configured release environments."
  }
}

run "arm_can_inspect_only_the_application_repository" {
  command = plan
  plan_options { target = [aws_iam_role_policy.production_deploy] }
  variables {
    environment          = "prod"
    github_environment   = "production"
    ECS_CPU_ARCHITECTURE = "ARM64"
  }
  assert {
    condition     = one([for s in jsondecode(aws_iam_role_policy.production_deploy[0].policy).Statement : s.Resource if contains(flatten([s.Action]), "ecr:GetDownloadUrlForLayer")]) == "arn:aws:ecr:us-east-1:123456789012:repository/meeting-notes-prod-bot-repo"
    error_message = "ARM image verification may inspect only the application ECR repository."
  }
}
