locals {
  sandbox_recording_mix = terraform.workspace == "sandbox" && var.environment == "sandbox"
  recording_mix_environment = [for renderer in module.recording_mix : {
    name  = "RECORDING_MIX_FUNCTION"
    value = renderer.function_name
  }]
}

module "recording_mix" {
  count         = local.sandbox_recording_mix ? 1 : 0
  source        = "./modules/recording-mix"
  name          = "${local.name_prefix}-recording-mix"
  bucket_arn    = aws_s3_bucket.transcripts.arn
  bucket_name   = local.transcripts_bucket_name
  prefix        = var.TRANSCRIPTS_PREFIX
  kms_key_arn   = aws_kms_key.app_general.arn
  bot_role_name = aws_iam_role.ecs_task_app_role.name
  region        = var.aws_region
  package_path  = "recording-mix.zip"
}
