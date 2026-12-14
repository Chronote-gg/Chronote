mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111" }
  }
}
mock_provider "github" {}
mock_provider "grafana" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  GITHUB_TOKEN      = "mock"
  DISCORD_CLIENT_ID = "mock"
  API_DOMAIN        = "api.example.test"
}

run "sandbox_trial_uses_the_same_kms_key" {
  command = plan
  variables {
    environment                 = "sandbox"
    github_environment          = "sandbox"
    TRANSCRIPTS_BUCKET_KEY_MODE = "sandbox"
  }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  assert {
    condition = alltrue([for rule in aws_s3_bucket_server_side_encryption_configuration.transcripts.rule :
      rule.bucket_key_enabled &&
      contains(rule.blocked_encryption_types, "SSE-C") &&
      one(rule.apply_server_side_encryption_by_default).sse_algorithm == "aws:kms" &&
      one(rule.apply_server_side_encryption_by_default).kms_master_key_id == aws_kms_key.app_general.arn
    ]) && length(aws_s3_bucket_server_side_encryption_configuration.transcripts.rule) == 1
    error_message = "Sandbox must keep customer-managed KMS encryption and block SSE-C."
  }
}

run "sandbox_rollback_restores_the_old_default" {
  command = plan
  variables {
    environment        = "sandbox"
    github_environment = "sandbox"
  }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  assert {
    condition     = !one(aws_s3_bucket_server_side_encryption_configuration.transcripts.rule).bucket_key_enabled
    error_message = "Reverting the option must restore per-object KMS requests on new writes."
  }
}

run "sandbox_rejects_a_different_bucket" {
  command = plan
  variables {
    environment                 = "sandbox"
    github_environment          = "sandbox"
    TRANSCRIPTS_BUCKET          = "different.example.test"
    TRANSCRIPTS_BUCKET_KEY_MODE = "sandbox"
  }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  expect_failures = [var.TRANSCRIPTS_BUCKET_KEY_MODE]
}

run "production_stays_off_by_default" {
  command = plan
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  assert {
    condition     = !one(aws_s3_bucket_server_side_encryption_configuration.transcripts.rule).bucket_key_enabled
    error_message = "Production must stay on per-object KMS by default."
  }
}

run "production_rejects_a_sandbox_setting" {
  command = plan
  variables { TRANSCRIPTS_BUCKET_KEY_MODE = "sandbox" }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  expect_failures = [var.TRANSCRIPTS_BUCKET_KEY_MODE]
}

run "production_rejects_an_object_scoped_collector" {
  command = plan
  variables {
    TRANSCRIPTS_BUCKET_KEY_MODE            = "production-after-sandbox"
    enable_production_acceptance_collector = true
  }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  expect_failures = [var.TRANSCRIPTS_BUCKET_KEY_MODE]
}

run "production_requires_its_own_opt_in" {
  command = plan
  variables { TRANSCRIPTS_BUCKET_KEY_MODE = "production-after-sandbox" }
  plan_options { target = [aws_s3_bucket_server_side_encryption_configuration.transcripts] }
  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.transcripts.rule).bucket_key_enabled
    error_message = "The separate post-Sandbox production option must reach the transcript bucket."
  }
}
