locals { notes_name = "${var.table_prefix}notes-finish" }

variable "stream_start" { type = string }

resource "aws_sqs_queue" "failures" {
  name                      = "${var.table_prefix}finish-worker-failures"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

resource "aws_cloudwatch_metric_alarm" "worker_failure_queue" {
  alarm_name          = "${var.table_prefix}finish-worker-failures"
  alarm_description   = "A meeting finish worker sent failed work to its failure queue. Check the notes and recording Lambda logs and the queue."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.failures.name }
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 1
  period              = 60
  statistic           = "Maximum"
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.alert_actions
}

resource "aws_lambda_event_source_mapping" "recording" {
  event_source_arn       = var.stream_arn
  function_name          = aws_lambda_function.renderer.arn
  starting_position      = var.stream_start
  batch_size             = 1
  maximum_retry_attempts = 5
  filter_criteria {
    filter {
      pattern = jsonencode({ eventName = ["MODIFY"], dynamodb = { NewImage = { recordingJob = { M = { state = { S = ["pending"] } } } } } })
    }
  }
  destination_config {
    on_failure { destination_arn = aws_sqs_queue.failures.arn }
  }
}

resource "aws_iam_role" "notes" {
  name               = local.notes_name
  assume_role_policy = aws_iam_role.renderer.assume_role_policy
}

resource "aws_cloudwatch_log_group" "notes" {
  name              = "/aws/lambda/${local.notes_name}"
  retention_in_days = 365
  kms_key_id        = var.kms_key_arn
}

resource "aws_iam_role_policy" "notes" {
  role = aws_iam_role.notes.id
  name = "finish-checkpoint-notes"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:BatchGetItem"], Resource = concat(var.notes_read_tables, var.notes_write_tables, [var.history_arn, "${var.history_arn}/index/*"], [for arn in var.notes_read_tables : "${arn}/index/*"]) },
    { Effect = "Allow", Action = ["dynamodb:UpdateItem", "dynamodb:PutItem", "dynamodb:BatchWriteItem"], Resource = concat([var.history_arn], var.notes_write_tables) },
    { Effect = "Allow", Action = ["s3:GetObject", "s3:GetObjectVersion"], Resource = "${local.folder}/*" },
    { Effect = "Allow", Action = ["s3:PutObject"], Resource = [for file in ["chat.txt", "chat.json", "transcript.json"] : "${local.folder}/${file}"] },
    { Effect = "Allow", Action = "secretsmanager:GetSecretValue", Resource = values(var.notes_secrets) },
    { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = var.kms_key_arn, Condition = { StringEquals = { "kms:ViaService" = ["s3.${var.region}.amazonaws.com", "secretsmanager.${var.region}.amazonaws.com", "dynamodb.${var.region}.amazonaws.com"] } } },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.notes.arn}:*" },
    { Effect = "Allow", Action = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"], Resource = "*" },
    { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.failures.arn }
  ] })
}

resource "aws_lambda_function" "notes" {
  #checkov:skip=CKV_AWS_117 reason: The notes worker uses public model and Discord endpoints from the Lambda-managed network.
  #checkov:skip=CKV_AWS_272 reason: Lambda code signing supports ZIP packages. Release jobs pin the container to an immutable ECR digest.
  kms_key_arn   = var.kms_key_arn
  function_name = local.notes_name
  package_type  = "Image"
  image_uri     = var.image_uri
  architectures = ["x86_64"]
  image_config { command = ["dist/apps/finishWorkers/main.notes"] }
  role        = aws_iam_role.notes.arn
  timeout     = 900
  memory_size = 2048
  ephemeral_storage { size = 10240 }
  reserved_concurrent_executions = 4
  tracing_config { mode = "Active" }
  dead_letter_config { target_arn = aws_sqs_queue.failures.arn }
  environment {
    variables = merge(var.notes_env, {
      RUNTIME_ROLE           = "notes-worker", MEETING_TEMP_DIR = "/tmp/meetings", TRANSCRIPTS_BUCKET = var.bucket_name,
      TRANSCRIPTS_PREFIX     = var.prefix, DDB_TABLE_PREFIX = var.table_prefix,
      RECORDING_MIX_FUNCTION = var.name, FINISH_SECRET_ARNS = jsonencode(var.notes_secrets)
    })
  }
  lifecycle {
    # The release job advances the code after Terraform creates the function.
    ignore_changes = [image_uri]
    precondition {
      condition = !contains(keys(var.notes_secrets), "STRIPE_SECRET_KEY") || alltrue([
        for name in ["STRIPE_SUCCESS_URL", "STRIPE_CANCEL_URL"] : trimspace(lookup(var.notes_env, name, "")) != ""
      ])
      error_message = "The notes Lambda requires STRIPE_SUCCESS_URL and STRIPE_CANCEL_URL when configured with STRIPE_SECRET_KEY."
    }
  }
  depends_on = [aws_iam_role_policy.notes]
}

output "notes_name" { value = aws_lambda_function.notes.function_name }
output "notes_arn" { value = aws_lambda_function.notes.arn }

variable "alert_actions" {
  type = list(string)
}

resource "aws_cloudwatch_log_metric_filter" "recording_failed" {
  name           = "${var.name}-exhausted"
  log_group_name = aws_cloudwatch_log_group.renderer.name
  pattern        = "\"Checkpoint recording retries exhausted\""

  metric_transformation {
    name      = "${var.name}-exhausted"
    namespace = "Chronote/Finish"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "recording_failed" {
  alarm_name          = "${var.name}-exhausted"
  alarm_description   = "A recording worker exhausted its render attempts."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 1
  metric_name         = aws_cloudwatch_log_metric_filter.recording_failed.metric_transformation[0].name
  namespace           = aws_cloudwatch_log_metric_filter.recording_failed.metric_transformation[0].namespace
  period              = 60
  statistic           = "Sum"
  treat_missing_data  = "notBreaching"
  alarm_actions       = var.alert_actions
}
