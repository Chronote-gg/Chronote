mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
}
mock_provider "github" {}
mock_provider "grafana" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  GITHUB_TOKEN      = "mock"
  DISCORD_CLIENT_ID = "mock"
}

run "deepgram_filter_matches_plain_text_by_log_group_name" {
  command = plan
  plan_options {
    target = [
      aws_cloudwatch_log_metric_filter.deepgram_diarization_failed[0],
      aws_cloudwatch_metric_alarm.deepgram_diarization_failed[0],
    ]
  }
  variables { alert_email = "alerts@example.com" }

  assert {
    condition     = aws_cloudwatch_log_metric_filter.deepgram_diarization_failed[0].log_group_name == "/ecs/meeting-notes-prod-bot"
    error_message = "The Deepgram filter must read the app log group by its name."
  }

  assert {
    # Plain-text console output, so the pattern is a quoted substring and not a
    # JSON selector, and must stay byte-identical to the logged event name.
    condition     = aws_cloudwatch_log_metric_filter.deepgram_diarization_failed[0].pattern == "\"DeepgramDiarizationFailed\""
    error_message = "The Deepgram filter pattern must match the logged event name as a quoted substring."
  }
}

# ignore_changes is not readable from a test expression, so this pins only that
# the placeholder version exists while the flag is off and is recognizably fake.
run "deepgram_secret_is_seeded_with_a_placeholder" {
  command = plan
  plan_options {
    target = [aws_secretsmanager_secret_version.deepgram_api_key_placeholder]
  }

  assert {
    condition     = nonsensitive(aws_secretsmanager_secret_version.deepgram_api_key_placeholder[0].secret_string) == "placeholder"
    error_message = "The Deepgram secret must be seeded with a placeholder so ENABLE_DEEPGRAM cannot block task start."
  }
}

run "deepgram_placeholder_is_unmanaged_once_the_key_is_wired" {
  command = plan
  plan_options {
    target = [aws_secretsmanager_secret_version.deepgram_api_key_placeholder]
  }
  variables { ENABLE_DEEPGRAM = true }

  assert {
    condition     = length(aws_secretsmanager_secret_version.deepgram_api_key_placeholder) == 0
    error_message = "With ENABLE_DEEPGRAM on, Terraform must not manage a Deepgram secret version that a later apply could recreate over the real key."
  }
}
