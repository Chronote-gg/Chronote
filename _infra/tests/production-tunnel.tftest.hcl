mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_appconfig_application" {
    defaults = { id = "app1234" }
  }
  mock_resource "aws_appconfig_environment" {
    defaults = { environment_id = "env1234" }
  }
  mock_resource "aws_appconfig_configuration_profile" {
    defaults = { configuration_profile_id = "prf1234" }
  }
  mock_resource "aws_appconfig_deployment_strategy" {
    defaults = { id = "str1234" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:example-123abc" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/test" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { domain_name = "example.cloudfront.net", hosted_zone_id = "EDGE", id = "TEST" }
  }
  mock_resource "aws_lb" {
    defaults = { dns_name = "example.alb.test", zone_id = "ALB", arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/example/1234567890123456" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:123456789012:meeting-notes-prod-critical-alerts" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/mock" }
  }
  mock_resource "aws_ecs_cluster" {
    defaults = { arn = "arn:aws:ecs:us-east-1:123456789012:cluster/meeting-notes-prod-bot-cluster" }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = { arn = "arn:aws:cloudfront::123456789012:function/mock" }
  }
  mock_data "aws_route53_zone" {
    defaults = { zone_id = "EXAMPLE" }
  }
  mock_data "aws_ecs_service" {
    defaults = {
      status          = "ACTIVE"
      desired_count   = 1
      deployments     = [{ status = "PRIMARY", task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7", desired_count = 1, running_count = 1, pending_count = 0 }]
      load_balancer   = [{ container_name = "bot", container_port = 3001, target_group_arn = "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/test/1234567890123456" }]
      running_count   = 1
      pending_count   = 0
      task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7"
    }
  }
  mock_data "aws_ecs_task_definition" {
    defaults = {
      container_definitions = <<-JSON
      [{"name":"production-cloudflared","command":["/bin/bash","scripts/deployment/start-production-tunnel.sh","22222222-2222-2222-2222-222222222222"],"secrets":[{"valueFrom":"arn:aws:secretsmanager:us-east-1:123456789012:secret:meeting-notes-prod/cloudflare-tunnel-22222222-2222-2222-2222-222222222222-aBc123"}]}]
      JSON
    }
  }
}
mock_provider "github" {}
mock_provider "grafana" {}
mock_provider "archive" {}
mock_provider "random" {}

variables {
  GITHUB_TOKEN                        = "mock"
  DISCORD_CLIENT_ID                   = "mock"
  ENABLE_ELASTICACHE                  = false
  API_DOMAIN                          = "api.chronote.gg"
  HOSTED_ZONE_NAME                    = "chronote.gg"
  API_CERT_ARN                        = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111"
  alert_email                         = "alerts@example.test"
  PRODUCTION_TUNNEL_CAPACITY_VERIFIED = true
  PRODUCTION_TUNNEL_ID                = "22222222-2222-2222-2222-222222222222"
  PRODUCTION_TUNNEL_SECRET_ARN        = "arn:aws:secretsmanager:us-east-1:123456789012:secret:meeting-notes-prod/cloudflare-tunnel-22222222-2222-2222-2222-222222222222-aBc123"
  PRODUCTION_TUNNEL_CLIENT_CERT_ARN   = "arn:aws:acm:us-east-1:123456789012:certificate/33333333-3333-3333-3333-333333333333"
}

run "default_keeps_the_alb" {
  command = plan
  variables { PRODUCTION_TUNNEL_CAPACITY_VERIFIED = false }
  plan_options {
    target = [aws_route53_record.api_alias, aws_iam_role_policy.production_tunnel, aws_cloudwatch_metric_alarm.production_tunnel, aws_lambda_function.production_tunnel_probe]
  }
  assert {
    condition = (
      aws_route53_record.api_alias[0].alias[0].zone_id == "ALB" &&
      length(aws_cloudfront_distribution.production_tunnel_api) == 0 &&
      length(aws_iam_role_policy.production_tunnel) == 0 &&
      length(aws_cloudwatch_metric_alarm.production_tunnel) == 0 &&
      length(aws_lambda_function.production_tunnel_probe) == 0
    )
    error_message = "Every new production resource must be opt-in."
  }
}

run "unverified_worker_capacity_keeps_the_connector_off" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE             = "prepare"
    PRODUCTION_TUNNEL_CAPACITY_VERIFIED = false
  }
  plan_options { target = [aws_ecs_task_definition.app_task] }
  expect_failures = [var.PRODUCTION_TUNNEL_STAGE]
}

run "parallel_ingress" {
  command = plan
  variables { PRODUCTION_TUNNEL_STAGE = "prepare" }
  override_data {
    target          = data.aws_ecs_task_definition.production_ingress
    override_during = plan
    values          = { container_definitions = "[{\"name\":\"meeting-notes-prod-bot\"}]" }
  }
  plan_options {
    target = [aws_route53_record.api_alias, aws_iam_role_policy.production_tunnel, aws_cloudwatch_metric_alarm.production_tunnel, aws_lambda_function.production_tunnel_probe, data.aws_ecs_service.production_ingress]
  }
  assert {
    condition = (
      aws_route53_record.api_alias[0].alias[0].zone_id == "ALB" &&
      length(aws_cloudfront_distribution.production_tunnel_api) == 1 &&
      alltrue([for key in ["burst", "sustained"] :
        aws_cloudwatch_metric_alarm.production_tunnel[key].evaluation_periods == 3 &&
        aws_cloudwatch_metric_alarm.production_tunnel[key].datapoints_to_alarm == 2 &&
        aws_cloudwatch_metric_alarm.production_tunnel[key].threshold == 5
      ]) &&
      one(aws_cloudfront_distribution.production_tunnel_api[0].origin).custom_origin_config[0].origin_mtls_config[0].client_certificate_arn == var.PRODUCTION_TUNNEL_CLIENT_CERT_ARN &&
      aws_lambda_function.production_tunnel_probe[0].environment[0].variables.ACTIVE == "false" &&
      aws_lambda_function.production_tunnel_probe[0].environment[0].variables.ALB_ONLY_DEFINITION == data.aws_ecs_service.production_ingress[0].task_definition
    )
    error_message = "Prepare must keep DNS on the ALB while creating the parallel mTLS edge."
  }
  assert {
    condition = (
      toset(aws_cloudfront_distribution.production_tunnel_api[0].default_cache_behavior[0].allowed_methods) == toset(["GET", "HEAD", "OPTIONS", "DELETE", "PATCH", "PUT", "POST"]) &&
      aws_cloudfront_distribution.production_tunnel_api[0].default_cache_behavior[0].cache_policy_id == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" &&
      aws_cloudfront_distribution.production_tunnel_api[0].default_cache_behavior[0].origin_request_policy_id == "b689b0a8-53d0-40ab-baf2-68738e2966ac" &&
      one(aws_cloudfront_distribution.production_tunnel_api[0].origin).custom_origin_config[0].origin_read_timeout == 60 &&
      one(aws_cloudfront_distribution.production_tunnel_api[0].origin).custom_origin_config[0].origin_protocol_policy == "https-only" &&
      alltrue([for response in aws_cloudfront_distribution.production_tunnel_api[0].custom_error_response : response.error_caching_min_ttl == 0])
    )
    error_message = "Preserve API methods, credentials, cookies, query strings, HTTPS and the stream idle timeout without shared caching."
  }
  assert {
    condition = (
      aws_iam_role_policy.production_tunnel[0].role == aws_iam_role.ecs_task_execution_role.name &&
      jsondecode(aws_iam_role_policy.production_tunnel[0].policy).Statement == [{ Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = var.PRODUCTION_TUNNEL_SECRET_ARN }]
    )
    error_message = "Grant only this connector secret to the production task execution role."
  }
}

run "serve_preserves_the_alb" {
  command = plan
  variables { PRODUCTION_TUNNEL_STAGE = "serve" }
  plan_options {
    target = [aws_route53_record.api_alias, data.aws_ecs_task_definition.production_ingress, aws_lambda_function.production_tunnel_probe]
  }
  assert {
    condition = (
      aws_lambda_function.production_tunnel_probe[0].environment[0].variables.ALB_ONLY_DEFINITION == "" &&
      aws_route53_record.api_alias[0].alias[0].zone_id == "EDGE" && length(aws_lb.api_alb) == 1
    )
    error_message = "Keep the ALB available for rollback after switching DNS."
  }
}

run "render_the_tunnel_task" {
  command = plan
  variables { PRODUCTION_TUNNEL_STAGE = "prepare" }
  plan_options { target = [aws_ecs_task_definition.app_task] }
  assert {
    condition = (
      length(jsondecode(aws_ecs_task_definition.app_task.container_definitions)) == 2 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].healthCheck.command[3] == "service" &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].healthCheck.interval == 30 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].healthCheck.retries == 3 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].healthCheck.timeout == 7 &&
      one([for entry in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].environment : entry.value if entry.name == "PRODUCTION_API_TUNNEL_ORIGIN"]) == local.production_tunnel_origin &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].healthCheck.command[3] == "connector" &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].essential == false &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].secrets[0].valueFrom == var.PRODUCTION_TUNNEL_SECRET_ARN &&
      !contains([for secret in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].secrets : secret.valueFrom], var.PRODUCTION_TUNNEL_SECRET_ARN) &&
      aws_ecs_task_definition.app_task.memory == "2048" &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].memory == 1920 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].memory == 128 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].memoryReservation == 64 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].stopTimeout == 120 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].stopTimeout == 20 &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].logConfiguration.options["awslogs-stream-prefix"] == "production-cloudflared" &&
      jsondecode(aws_ecs_task_definition.app_task.container_definitions)[1].command == ["/bin/bash", "scripts/deployment/start-production-tunnel.sh", var.PRODUCTION_TUNNEL_ID] &&
      sum([for container in jsondecode(aws_ecs_task_definition.app_task.container_definitions) : container.cpu]) == 1024
    )
    error_message = "Only the nonessential connector may receive the secret. Keep both health checks and existing task capacity."
  }
}

run "reused_viewer_certificate_is_rejected" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE           = "prepare"
    PRODUCTION_TUNNEL_CLIENT_CERT_ARN = "arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111"
  }
  plan_options { target = [aws_cloudfront_distribution.production_tunnel_api] }
  expect_failures = [aws_cloudfront_distribution.production_tunnel_api]
}

run "discord_only_alerts_are_insufficient" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE  = "prepare"
    alert_email              = ""
    alert_discord_channel_id = "12345"
  }
  plan_options { target = [aws_cloudfront_distribution.production_tunnel_api] }
  expect_failures = [var.PRODUCTION_TUNNEL_STAGE]
}

run "sandbox_cannot_enable_production_tunnel" {
  command = plan
  variables {
    environment             = "sandbox"
    github_environment      = "sandbox"
    PRODUCTION_TUNNEL_STAGE = "prepare"
  }
  plan_options { target = [aws_cloudfront_distribution.production_tunnel_api] }
  expect_failures = [var.PRODUCTION_TUNNEL_STAGE]
}

run "reject_foreign_credential" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE      = "prepare"
    PRODUCTION_TUNNEL_SECRET_ARN = "arn:aws:secretsmanager:us-east-1:123456789012:secret:meeting-notes-sandbox/cloudflare-tunnel-trial-aBc123"
  }
  plan_options { target = [aws_iam_role_policy.production_tunnel] }
  expect_failures = [aws_iam_role_policy.production_tunnel]
}

run "reject_cutover_before_deploy" {
  command = plan
  variables { PRODUCTION_TUNNEL_STAGE = "serve" }
  override_data {
    target          = data.aws_ecs_task_definition.production_ingress
    override_during = plan
    values          = { container_definitions = "[{\"name\":\"bot\"}]" }
  }
  plan_options { target = [data.aws_ecs_task_definition.production_ingress] }
  expect_failures = [data.aws_ecs_task_definition.production_ingress]
}

run "serving_primary_allows_a_protected_task_to_drain" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE = "serve"
  }
  override_data {
    target          = data.aws_ecs_service.production_ingress
    override_during = plan
    values = {
      status          = "ACTIVE"
      load_balancer   = []
      desired_count   = 1
      running_count   = 2
      pending_count   = 0
      task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7"
      deployments = [{ status = "PRIMARY", task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7", desired_count = 1, running_count = 1, pending_count = 0 },
      { status = "ACTIVE", task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:6", desired_count = 1, running_count = 1, pending_count = 0 }]
    }
  }
  plan_options { target = [data.aws_ecs_service.production_ingress] }
  assert {
    condition     = data.aws_ecs_service.production_ingress[0].running_count == 2
    error_message = "A healthy primary alongside an older recording must allow unrelated plans. The saved-plan guard rejects DNS changes during overlap."
  }
}

run "reject_unsettled_retirement" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE            = "retire"
    ENABLE_API_ALB                     = false
    ENABLE_API_ALB_DELETION_PROTECTION = false
  }
  override_data {
    target          = data.aws_ecs_service.production_ingress
    override_during = plan
    values = {
      status          = "ACTIVE"
      load_balancer   = []
      desired_count   = 1
      running_count   = 1
      pending_count   = 0
      task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7"
      deployments     = [{ status = "PRIMARY", task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7", desired_count = 1, running_count = 1, pending_count = 1 }]
    }
  }
  plan_options { target = [data.aws_ecs_service.production_ingress] }
  expect_failures = [data.aws_ecs_service.production_ingress]
}

run "reject_retirement_while_attached" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE            = "retire"
    ENABLE_API_ALB                     = false
    ENABLE_API_ALB_DELETION_PROTECTION = false
  }
  plan_options { target = [data.aws_ecs_service.production_ingress] }
  expect_failures = [data.aws_ecs_service.production_ingress]
}

run "retire_only_after_detachment" {
  command = plan
  variables {
    PRODUCTION_TUNNEL_STAGE            = "retire"
    ENABLE_API_ALB                     = false
    ENABLE_API_ALB_DELETION_PROTECTION = false
  }
  override_data {
    target          = data.aws_ecs_service.production_ingress
    override_during = plan
    values = {
      status          = "ACTIVE"
      load_balancer   = []
      desired_count   = 1
      running_count   = 1
      pending_count   = 0
      task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7"
      deployments     = [{ status = "PRIMARY", task_definition = "arn:aws:ecs:us-east-1:123456789012:task-definition/meeting-notes-prod-bot-task:7", desired_count = 1, running_count = 1, pending_count = 0 }]
    }
  }
  plan_options {
    target = [aws_route53_record.api_alias, aws_cloudwatch_metric_alarm.production_tunnel, data.aws_ecs_task_definition.production_ingress, aws_iam_role_policy_attachment.production_deploy_routing]
  }
  assert {
    condition = (
      length(aws_lb.api_alb) == 0 &&
      length(aws_iam_role_policy_attachment.production_deploy_routing) == 0 &&
      aws_route53_record.api_alias[0].alias[0].zone_id == "EDGE" &&
      length(aws_cloudwatch_metric_alarm.production_tunnel) == 5 &&
      alltrue([for key, alarm in aws_cloudwatch_metric_alarm.production_tunnel :
        alarm.alarm_actions == toset([aws_sns_topic.critical_alerts[0].arn]) &&
        alarm.ok_actions == alarm.alarm_actions &&
        alarm.treat_missing_data == (key == "origin" ? "notBreaching" : "breaching")
      ])
    )
    error_message = "After retirement all five replacement paths must still page the critical topic."
  }
}
