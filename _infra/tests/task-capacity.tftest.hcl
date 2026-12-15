mock_provider "aws" {
  override_during = plan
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
    defaults = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111", policy = "{}" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/test" }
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
    defaults = { arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:test-123456" }
  }
}
mock_provider "github" {}
mock_provider "grafana" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  GITHUB_TOKEN         = "mock"
  DISCORD_CLIENT_ID    = "mock"
  ENABLE_ELASTICACHE   = false
  API_DOMAIN           = "api.example.test"
  DISCORD_CALLBACK_URL = "https://api.example.test/auth/discord/callback"
}

run "production_has_one_cpu_and_two_gib" {
  command = plan
  plan_options { target = [aws_ecs_cluster.main, aws_ecs_task_definition.app_task] }
  assert {
    condition     = !contains([for entry in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].environment : entry.name], "COMPRESS_CHECKPOINT_MANIFESTS")
    error_message = "A default rollout must keep writing plain checkpoint manifests."
  }
  assert {
    condition     = one(aws_ecs_cluster.main.setting).value == "enabled"
    error_message = "Production must keep Container Insights enabled for its critical alarms."
  }
  assert {
    condition     = aws_ecs_task_definition.app_task.cpu == "1024" && aws_ecs_task_definition.app_task.memory == "2048"
    error_message = "Production task must reserve one vCPU and 2 GiB."
  }
  assert {
    condition     = var.ECS_CPU_ARCHITECTURE == "X86_64" && length(aws_ecs_task_definition.app_task.runtime_platform) == 0
    error_message = "Default releases keep implicit x86."
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].cpu == 1024 && jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].memory == 2048
    error_message = "Production container limits must match the task capacity."
  }
  assert {
    condition     = one(aws_ecs_task_definition.app_task.ephemeral_storage).size_in_gib == 60
    error_message = "Production task must reserve 60 GiB of ephemeral storage."
  }
}

# The disk alarms follow the reserved size: 75 and 95 percent of it, in the
# decimal GB that EphemeralStorageUtilized reports.
run "disk_alarms_follow_the_reserved_storage" {
  command = plan
  plan_options { target = [aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical] }
  variables { alert_email = "alerts@example.com" }
  assert {
    condition     = aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak[0].threshold == 48 && aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical[0].threshold == 61.2
    error_message = "Production disk alarms must sit at 75 and 95 percent of 60 GiB."
  }
}

run "sandbox_disables_container_insights_and_its_alarms" {
  command = plan
  plan_options { target = [aws_ecs_cluster.main, aws_cloudwatch_metric_alarm.ecs_no_running_tasks, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical] }
  variables {
    environment        = "sandbox"
    github_environment = "sandbox"
    alert_email        = "alerts@example.com"
  }
  assert {
    condition     = one(aws_ecs_cluster.main.setting).value == "disabled"
    error_message = "Sandbox must skip paid Container Insights metrics."
  }
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.ecs_no_running_tasks) + length(aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak) + length(aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical) == 0
    error_message = "Sandbox must skip alarms whose metrics require Container Insights."
  }
}

run "sandbox_keeps_existing_capacity" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task] }
  variables {
    environment        = "sandbox"
    github_environment = "sandbox"
  }
  assert {
    condition     = aws_ecs_task_definition.app_task.cpu == "512" && aws_ecs_task_definition.app_task.memory == "1024"
    error_message = "Sandbox must retain half a vCPU and 1 GiB."
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].cpu == 512 && jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].memory == 1024
    error_message = "Sandbox container limits must retain their existing capacity."
  }
  assert {
    condition     = length(aws_ecs_task_definition.app_task.ephemeral_storage) == 0
    error_message = "Sandbox keeps the 20 GiB Fargate default, which costs nothing extra."
  }
}

run "sandbox_can_enable_checkpoint_compression" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task] }
  variables {
    environment                   = "sandbox"
    github_environment            = "sandbox"
    COMPRESS_CHECKPOINT_MANIFESTS = true
  }
  assert {
    condition     = one([for entry in jsondecode(aws_ecs_task_definition.app_task.container_definitions)[0].environment : entry.value if entry.name == "COMPRESS_CHECKPOINT_MANIFESTS"]) == "true"
    error_message = "Sandbox must pass the checkpoint compression setting to the recording worker."
  }
}

run "no_replacement_pages_before_the_worker_publishes" {
  command = plan
  plan_options { target = [aws_cloudwatch_metric_alarm.ecs_no_live_tasks, aws_cloudwatch_metric_alarm.ecs_task_disk] }
  variables { alert_email = "alerts@example.com" }
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.ecs_no_live_tasks) + length(aws_cloudwatch_metric_alarm.ecs_task_disk) == 0
    error_message = "An infrastructure plan before the publishing release must not create missing-data pages."
  }
}

run "verified_cutover_keeps_readiness_and_disk_alarms" {
  command = plan
  plan_options {
    target = [
      aws_ecs_cluster.main, aws_ecs_task_definition.app_task,
      aws_cloudwatch_metric_alarm.ecs_no_running_tasks, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak,
      aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical, aws_cloudwatch_metric_alarm.ecs_no_live_tasks,
      aws_cloudwatch_metric_alarm.ecs_task_disk, aws_cloudwatch_metric_alarm.lifecycle,
      aws_sns_topic_subscription.critical_alerts_email
    ]
  }
  variables {
    alert_email                = "alerts@example.com"
    ECS_REPLACEMENT_ALERTS     = "verified"
    DISABLE_CONTAINER_INSIGHTS = true
  }

  assert {
    condition     = one(aws_ecs_cluster.main.setting).value == "disabled" && one(aws_ecs_task_definition.app_task.ephemeral_storage).size_in_gib == 60 && length(aws_cloudwatch_metric_alarm.ecs_no_running_tasks) + length(aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak) + length(aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical) == 0
    error_message = "Retiring Insights must keep production storage intact and remove only Insights alarms."
  }
  assert {
    condition = alltrue([
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].namespace == "AWS/ECS",
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].metric_name == "LiveTaskCount",
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].dimensions == tomap({ ClusterName = aws_ecs_cluster.main.name, ServiceName = aws_ecs_service.app_service.name }),
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].treat_missing_data == "breaching",
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].threshold == 1,
      aws_cloudwatch_metric_alarm.ecs_no_live_tasks[0].comparison_operator == "LessThanThreshold",
      aws_cloudwatch_metric_alarm.lifecycle["no_eligible_worker"].metric_name == "WorkerEligibleHeartbeat",
      aws_cloudwatch_metric_alarm.lifecycle["no_eligible_worker"].treat_missing_data == "breaching",
      one(aws_sns_topic_subscription.critical_alerts_email).endpoint == var.alert_email,
    ])
    error_message = "A lost service or a live but ineligible worker must still page the email subscriber."
  }
  assert {
    condition = alltrue([
      for a in values(aws_cloudwatch_metric_alarm.ecs_task_disk) :
      a.namespace == "meeting-notes-prod/Lifecycle" && length(coalesce(a.dimensions, {})) == 0
      ]) && alltrue([
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].metric_name == "TaskDiskProblem",
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].statistic == "Maximum",
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].period == 300,
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].evaluation_periods == 1,
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].threshold == 1,
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].comparison_operator == "GreaterThanOrEqualToThreshold",
      aws_cloudwatch_metric_alarm.ecs_task_disk["problem"].treat_missing_data == "notBreaching",
      aws_cloudwatch_metric_alarm.ecs_task_disk["critical"].metric_name == "TaskDiskUsedPercent",
      aws_cloudwatch_metric_alarm.ecs_task_disk["missing"].metric_name == "TaskDiskUsedPercent",
      aws_cloudwatch_metric_alarm.ecs_task_disk["critical"].statistic == "Maximum",
      aws_cloudwatch_metric_alarm.ecs_task_disk["critical"].period == 300,
      aws_cloudwatch_metric_alarm.ecs_task_disk["critical"].evaluation_periods == 1,
      aws_cloudwatch_metric_alarm.ecs_task_disk["critical"].threshold == 95,
      aws_cloudwatch_metric_alarm.ecs_task_disk["missing"].statistic == "SampleCount",
      aws_cloudwatch_metric_alarm.ecs_task_disk["missing"].treat_missing_data == "breaching",
      aws_cloudwatch_metric_alarm.ecs_task_disk["missing"].comparison_operator == "LessThanThreshold",
      aws_cloudwatch_metric_alarm.ecs_task_disk["missing"].threshold == 1,
    ])
    error_message = "Retain separate alarms for disk growth, imminent exhaustion and missing readings."
  }
}

run "verified_storage_change_keeps_parallel_alerts" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task, aws_ecs_cluster.main, aws_cloudwatch_metric_alarm.ecs_task_disk, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak, aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical] }
  variables {
    alert_email                 = "alerts@example.com"
    ECS_REPLACEMENT_ALERTS      = "verified"
    USE_VERIFIED_40_GIB_STORAGE = true
  }
  assert {
    condition     = one(aws_ecs_task_definition.app_task.ephemeral_storage).size_in_gib == 40 && one(aws_ecs_cluster.main.setting).value == "enabled" && length(aws_cloudwatch_metric_alarm.ecs_task_disk) == 3 && aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_leak[0].threshold == 32 && aws_cloudwatch_metric_alarm.ecs_ephemeral_storage_critical[0].threshold == 40.8
    error_message = "Restoring Insights at 40 GiB must preserve percent alarms and adjust both legacy thresholds."
  }
}

run "no_changes_without_telemetry_proof" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task, aws_ecs_cluster.main] }
  variables {
    alert_email                 = "alerts@example.com"
    ECS_REPLACEMENT_ALERTS      = "parallel"
    DISABLE_CONTAINER_INSIGHTS  = true
    USE_VERIFIED_40_GIB_STORAGE = true
  }
  expect_failures = [var.DISABLE_CONTAINER_INSIGHTS, var.USE_VERIFIED_40_GIB_STORAGE]
}

run "no_changes_without_email" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task, aws_ecs_cluster.main] }
  variables {
    alert_discord_channel_id    = "test"
    ECS_REPLACEMENT_ALERTS      = "verified"
    DISABLE_CONTAINER_INSIGHTS  = true
    USE_VERIFIED_40_GIB_STORAGE = true
  }
  expect_failures = [var.DISABLE_CONTAINER_INSIGHTS, var.USE_VERIFIED_40_GIB_STORAGE]
}

run "parked_sandbox_has_no_task_pages" {
  command = plan
  plan_options { target = [aws_cloudwatch_metric_alarm.ecs_no_live_tasks, aws_cloudwatch_metric_alarm.ecs_task_disk] }
  variables {
    environment            = "sandbox"
    github_environment     = "sandbox"
    alert_email            = "alerts@example.com"
    ECS_REPLACEMENT_ALERTS = "parallel"
    ECS_DESIRED_COUNT      = 0
  }
  assert {
    condition     = length(aws_cloudwatch_metric_alarm.ecs_no_live_tasks) + length(aws_cloudwatch_metric_alarm.ecs_task_disk) == 0
    error_message = "A parked Sandbox must not page on missing task telemetry."
  }
}

run "production_arm_keeps_capacity" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task] }
  variables { ECS_CPU_ARCHITECTURE = "ARM64" }
  assert {
    condition = alltrue([
      one(aws_ecs_task_definition.app_task.runtime_platform).cpu_architecture == "ARM64",
      one(aws_ecs_task_definition.app_task.runtime_platform).operating_system_family == "LINUX",
      aws_ecs_task_definition.app_task.cpu == "1024",
      aws_ecs_task_definition.app_task.memory == "2048",
    ])
    error_message = "ARM production keeps its vCPU and 2 GiB on Linux."
  }
}

run "sandbox_arm_keeps_capacity" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task] }
  variables {
    environment          = "sandbox"
    github_environment   = "sandbox"
    ECS_CPU_ARCHITECTURE = "ARM64"
  }
  assert {
    condition     = one(aws_ecs_task_definition.app_task.runtime_platform).cpu_architecture == "ARM64" && aws_ecs_task_definition.app_task.cpu == "512" && aws_ecs_task_definition.app_task.memory == "1024"
    error_message = "ARM Sandbox keeps half a vCPU and 1 GiB."
  }
}

run "reject_docker_platform_as_ecs_architecture" {
  command = plan
  plan_options { target = [aws_ecs_task_definition.app_task] }
  variables { ECS_CPU_ARCHITECTURE = "linux/arm64" }
  expect_failures = [var.ECS_CPU_ARCHITECTURE]
}
