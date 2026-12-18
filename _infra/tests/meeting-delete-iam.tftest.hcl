mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
}
mock_provider "github" {}
mock_provider "grafana" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  GITHUB_TOKEN       = "mock"
  DISCORD_CLIENT_ID  = "mock"
  ENABLE_ELASTICACHE = false
  API_DOMAIN         = "api.example.test"
}

run "meeting_deletes_belong_to_the_app_task_role_only" {
  command = plan
  plan_options {
    target = [
      aws_iam_policy.transcripts_meeting_delete,
      aws_iam_role_policy_attachment.ecs_task_transcripts_delete_policy,
      aws_iam_policy.transcripts_s3_policy,
      aws_iam_role_policy_attachment.ecs_task_exec_transcripts_policy,
    ]
  }
  assert {
    condition     = aws_iam_role_policy_attachment.ecs_task_transcripts_delete_policy.role == "meeting-notes-prod-ecs-task-app-role"
    error_message = "The meeting delete policy must attach to the app task role."
  }
  assert {
    condition     = aws_iam_policy.transcripts_meeting_delete.name == "meeting-notes-prod-bot-transcripts-delete-policy"
    error_message = "The Terraform roles may only create and attach policies named meeting-notes-<environment>-*."
  }
  assert {
    condition     = toset(flatten([for s in jsondecode(aws_iam_policy.transcripts_meeting_delete.policy).Statement : s.Action])) == toset(["s3:ListBucketVersions", "s3:DeleteObject", "s3:DeleteObjectVersion"])
    error_message = "The meeting delete policy must grant exactly version listing and object and version deletes."
  }
  assert {
    condition     = length([for a in flatten([for s in jsondecode(aws_iam_policy.transcripts_s3_policy.policy).Statement : s.Action]) : a if startswith(a, "s3:Delete")]) == 0
    error_message = "The transcripts policy shared with the execution role must not grant deletes."
  }
}
