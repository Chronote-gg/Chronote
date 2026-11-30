variable "name" { type = string }
variable "bucket_arn" { type = string }
variable "bucket_name" { type = string }
variable "prefix" { type = string }
variable "kms_key_arn" { type = string }
variable "bot_role_name" { type = string }
variable "region" { type = string }
variable "package_path" { type = string }

locals {
  prefix = var.prefix == "" ? "" : "${trimsuffix(var.prefix, "/")}/"
  folder = "${var.bucket_arn}/${local.prefix}*/*"
}

resource "aws_iam_role" "renderer" {
  name = var.name
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Action = "sts:AssumeRole", Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" } }
  ] })
}

resource "aws_cloudwatch_log_group" "renderer" {
  name              = "/aws/lambda/${var.name}"
  retention_in_days = 365
  kms_key_id        = var.kms_key_arn
}

resource "aws_iam_role_policy" "renderer" {
  role = aws_iam_role.renderer.id
  name = "render-checkpoint-audio"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "s3:GetObject", Resource = [
      "${local.folder}/checkpoints/v1/*/manifests/*.json",
      "${local.folder}/checkpoints/v1/*/audio/*"
    ] },
    { Effect = "Allow", Action = "s3:PutObject", Resource = "${local.folder}/renders/*.mp3" },
    { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = var.kms_key_arn,
      Condition = { StringEquals = { "kms:ViaService" = "s3.${var.region}.amazonaws.com" },
    StringLike = { "kms:EncryptionContext:aws:s3:arn" = [var.bucket_arn, "${local.folder}/*"] } } },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.renderer.arn}:*" },
    { Effect = "Allow", Action = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"], Resource = "*" }
  ] })
}

resource "aws_lambda_function" "renderer" {
  #checkov:skip=CKV_AWS_116 reason: Only invoked synchronously. The live finisher handles a failed receipt.
  #checkov:skip=CKV_AWS_117 reason: Only needs the regional S3 service, with access restricted by the execution role.
  #checkov:skip=CKV_AWS_173 reason: Environment holds the bucket name and prefix only.
  #checkov:skip=CKV_AWS_272 reason: The private reviewed Terraform bundle binds the exact ZIP digest.
  function_name                  = var.name
  role                           = aws_iam_role.renderer.arn
  runtime                        = "python3.13"
  architectures                  = ["x86_64"]
  handler                        = "handler.handler"
  filename                       = var.package_path
  source_code_hash               = filebase64sha256(var.package_path)
  memory_size                    = 2048
  timeout                        = 900
  reserved_concurrent_executions = 4
  tracing_config { mode = "Active" }
  ephemeral_storage { size = 10240 }
  environment {
    variables = { TRANSCRIPTS_BUCKET = var.bucket_name, TRANSCRIPTS_PREFIX = var.prefix }
  }
  depends_on = [aws_iam_role_policy.renderer]
}

resource "aws_iam_role_policy" "invoke" {
  role = var.bot_role_name
  name = var.name
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.renderer.arn }
  ] })
}

output "function_name" { value = aws_lambda_function.renderer.function_name }
