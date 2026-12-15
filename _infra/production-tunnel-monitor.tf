locals {
  production_probe_name      = "${local.name_prefix}-tunnel-probe"
  production_probe_namespace = "${local.name_prefix}/Ingress"
  production_probe_containers = flatten([
    for definition in data.aws_ecs_task_definition.production_ingress :
    jsondecode(definition.container_definitions)[*].name
  ])

  # Keep the target error threshold and both edge time scales. A public
  # request alone cannot catch a failed connector behind a healthy replica.
  production_tunnel_alarms = local.production_tunnel_enabled ? {
    origin = {
      metric      = "Origin5xx", period = 300, statistic = "Sum", threshold = 10, evaluations = 2
      description = "The production app returned elevated 5xx responses through the connector."
    }
    burst = {
      metric      = "EdgeBurst", period = 60, statistic = "Maximum", threshold = 5, evaluations = 3
      description = "Five or more CloudFront 5xx responses in five minutes, or edge counts are unavailable."
    }
    sustained = {
      metric      = "EdgeSustained", period = 60, statistic = "Maximum", threshold = 5, evaluations = 3
      description = "Five or more CloudFront 5xx responses in one hour, or edge counts are unavailable."
    }
    route = {
      metric      = "RouteHealthy", period = 60, statistic = "Minimum", threshold = 1, evaluations = 3
      description = "Public API, tunnel, TLS or direct-origin rejection check failed, or the probe stopped."
    }
    connectors = {
      metric      = "ConnectorsHealthy", period = 60, statistic = "Minimum", threshold = 1, evaluations = 3
      description = "A production worker or connector is unhealthy after startup, no healthy connector is serving, or the probe stopped."
    }
  } : {}
}

resource "aws_cloudwatch_log_metric_filter" "production_tunnel_origin" {
  count          = local.production_tunnel_enabled ? 1 : 0
  name           = "${local.name_prefix}-tunnel-origin-5xx"
  pattern        = "{ $.ChronoteProductionTunnel = \"Origin5xx\" }"
  log_group_name = aws_cloudwatch_log_group.app_log_group.name

  metric_transformation {
    name      = "Origin5xx"
    namespace = local.production_probe_namespace
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "production_tunnel" {
  for_each           = local.production_tunnel_alarms
  alarm_name         = "${local.name_prefix}-tunnel-${each.key}"
  alarm_description  = each.value.description
  namespace          = local.production_probe_namespace
  metric_name        = each.value.metric
  period             = each.value.period
  statistic          = each.value.statistic
  threshold          = each.value.threshold
  evaluation_periods = each.value.evaluations
  # Edge samples cover rolling windows. Absorb a single missed invocation
  # without turning persistent telemetry loss into a healthy signal.
  datapoints_to_alarm = contains(["burst", "sustained"], each.key) ? 2 : each.value.evaluations
  comparison_operator = each.value.statistic == "Minimum" ? "LessThanThreshold" : "GreaterThanOrEqualToThreshold"
  treat_missing_data  = each.key == "origin" ? "notBreaching" : "breaching"
  alarm_actions       = [aws_sns_topic.critical_alerts[0].arn]
  ok_actions          = [aws_sns_topic.critical_alerts[0].arn]
}

data "archive_file" "production_tunnel_probe" {
  count       = local.production_tunnel_enabled ? 1 : 0
  type        = "zip"
  source_file = "${path.module}/../build/tunnel-probe/production_tunnel.js"
  output_path = "${path.module}/production_tunnel.zip"
}

resource "aws_cloudwatch_log_group" "production_tunnel_probe" {
  count             = local.production_tunnel_enabled ? 1 : 0
  name              = "/aws/lambda/${local.production_probe_name}"
  kms_key_id        = aws_kms_key.app_general.arn
  retention_in_days = 365
  depends_on        = [aws_kms_key_policy.app_general]
}

resource "aws_iam_role" "production_tunnel_probe" {
  count = local.production_tunnel_enabled ? 1 : 0
  name  = local.production_probe_name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "production_tunnel_probe" {
  count = local.production_tunnel_enabled ? 1 : 0
  name  = local.production_probe_name
  role  = aws_iam_role.production_tunnel_probe[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.production_tunnel_probe[0].arn}:*"
      },
      {
        Effect    = "Allow"
        Action    = "ecs:ListTasks"
        Resource  = "*"
        Condition = { ArnEquals = { "ecs:cluster" = aws_ecs_cluster.main.arn } }
      },
      {
        Effect   = "Allow"
        Action   = "ecs:DescribeTasks"
        Resource = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.main.name}/*"
      },
      {
        # GetMetricStatistics has no resource-level permissions.
        Effect    = "Allow"
        Action    = "cloudwatch:GetMetricStatistics"
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestedRegion" = "us-east-1" } }
      }
    ]
  })
}

resource "aws_lambda_function" "production_tunnel_probe" {
  #checkov:skip=CKV_AWS_115: One scheduled invocation per minute with a 20-second deadline.
  #checkov:skip=CKV_AWS_116: Each check tests current state. Missed samples page through the alarms.
  #checkov:skip=CKV_AWS_117: The probe tests public ingress from outside the VPC.
  #checkov:skip=CKV_AWS_173: Only public names, resource identifiers and a stage flag, no secrets.
  #checkov:skip=CKV_AWS_50: Aggregate probe outcomes only. No distributed request traces.
  #checkov:skip=CKV_AWS_272: Built from the reviewed source bundled with the saved plan.
  count            = local.production_tunnel_enabled ? 1 : 0
  function_name    = local.production_probe_name
  role             = aws_iam_role.production_tunnel_probe[0].arn
  runtime          = "nodejs24.x"
  handler          = "production_tunnel.handler"
  timeout          = 20
  memory_size      = 128
  filename         = data.archive_file.production_tunnel_probe[0].output_path
  source_code_hash = data.archive_file.production_tunnel_probe[0].output_base64sha256

  environment {
    variables = {
      CLUSTER      = aws_ecs_cluster.main.arn
      SERVICE      = "${local.name_prefix}-bot-service"
      NAMESPACE    = local.production_probe_namespace
      API          = var.API_DOMAIN
      ORIGIN       = local.production_tunnel_origin
      EDGE         = aws_cloudfront_distribution.production_tunnel_api[0].domain_name
      DISTRIBUTION = aws_cloudfront_distribution.production_tunnel_api[0].id
      ACTIVE       = tostring(local.production_tunnel_active)
      # During the first prepare only, a protected ALB-only worker can keep
      # recording alongside the new task. Never exempt a connector revision.
      ALB_ONLY_DEFINITION = (
        !local.production_tunnel_active &&
        contains(local.production_probe_containers, "${local.name_prefix}-bot") &&
        !contains(local.production_probe_containers, "production-cloudflared")
      ) ? data.aws_ecs_service.production_ingress[0].task_definition : ""
    }
  }

  depends_on = [aws_iam_role_policy.production_tunnel_probe]
}

resource "aws_cloudwatch_event_rule" "production_tunnel_probe" {
  count               = local.production_tunnel_enabled ? 1 : 0
  name                = local.production_probe_name
  schedule_expression = "rate(1 minute)"
}

resource "aws_lambda_permission" "production_tunnel_probe" {
  count          = local.production_tunnel_enabled ? 1 : 0
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.production_tunnel_probe[0].function_name
  principal      = "events.amazonaws.com"
  source_account = data.aws_caller_identity.current.account_id
  source_arn     = aws_cloudwatch_event_rule.production_tunnel_probe[0].arn
}

resource "aws_cloudwatch_event_target" "production_tunnel_probe" {
  count = local.production_tunnel_enabled ? 1 : 0
  rule  = aws_cloudwatch_event_rule.production_tunnel_probe[0].name
  arn   = aws_lambda_function.production_tunnel_probe[0].arn
  retry_policy {
    maximum_event_age_in_seconds = 60
    maximum_retry_attempts       = 0
  }
  depends_on = [aws_lambda_permission.production_tunnel_probe, aws_cloudwatch_metric_alarm.production_tunnel]
}
