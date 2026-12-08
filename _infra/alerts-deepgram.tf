# --- Desktop speaker separation: Deepgram failures ---
# A failed diarization does not fail the recording, it silently falls back to
# the unseparated transcript, so without an alarm a revoked key or an empty
# balance would degrade every desktop recording unnoticed.

resource "aws_cloudwatch_log_metric_filter" "deepgram_diarization_failed" {
  count = local.alerts_enabled ? 1 : 0
  name  = "${local.name_prefix}-deepgram-diarization-failed"
  # By name, not reference: the log group depends on the KMS key policy, and a
  # reference would pull that policy into every Deepgram scoped plan.
  log_group_name = local.app_log_group_name
  pattern        = "\"DeepgramDiarizationFailed\""

  metric_transformation {
    # Namespaced per environment: sandbox and production share an account.
    namespace = "${local.name_prefix}/Logs"
    name      = "DeepgramDiarizationFailed"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "deepgram_diarization_failed" {
  count               = local.alerts_enabled ? 1 : 0
  alarm_name          = "${local.name_prefix}-deepgram-diarization-failed"
  alarm_description   = "Deepgram speaker separation is failing for desktop recordings. Affected recordings fall back to the unseparated transcript; check the Deepgram key, balance and status."
  namespace           = aws_cloudwatch_log_metric_filter.deepgram_diarization_failed[0].metric_transformation[0].namespace
  metric_name         = aws_cloudwatch_log_metric_filter.deepgram_diarization_failed[0].metric_transformation[0].name
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  # ARN built from the topic name, not a reference: the topic depends on the KMS
  # key policy, and a reference would pull that policy into scoped plans.
  alarm_actions = [local.critical_alerts_topic_arn]
  ok_actions    = [local.critical_alerts_topic_arn]

  tags = {
    Project     = "${var.project_name}-discord-bot"
    Environment = var.environment
  }
}
