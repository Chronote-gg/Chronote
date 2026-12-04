variable "name" { type = string }
variable "bucket_arn" { type = string }
variable "bucket_name" { type = string }
variable "prefix" { type = string }
variable "kms_key_arn" { type = string }
variable "bot_role_name" { type = string }
variable "region" { type = string }
variable "image_uri" { type = string }
variable "history_arn" { type = string }
variable "stream_arn" { type = string }
variable "table_prefix" { type = string }
variable "notes_env" { type = map(string) }
variable "notes_secrets" { type = map(string) }
variable "notes_read_tables" { type = list(string) }
variable "notes_write_tables" { type = list(string) }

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
    { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:UpdateItem"], Resource = var.history_arn },
    { Effect = "Allow", Action = ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator", "dynamodb:ListStreams"], Resource = var.stream_arn },
    { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.failures.arn },
    { Effect = "Allow", Action = ["s3:PutObject", "s3:GetObject", "s3:GetObjectVersion"], Resource = "${local.folder}/renders/*.mp3" },
    { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = var.kms_key_arn,
      Condition = { StringEquals = { "kms:ViaService" = "s3.${var.region}.amazonaws.com" },
    StringLike = { "kms:EncryptionContext:aws:s3:arn" = [var.bucket_arn, "${local.folder}/*"] } } },
    { Effect = "Allow", Action = ["kms:Decrypt"], Resource = var.kms_key_arn, Condition = { StringEquals = { "kms:ViaService" = "dynamodb.${var.region}.amazonaws.com", "kms:EncryptionContext:aws:dynamodb:tableName" = element(reverse(split("/", var.history_arn)), 0) } } },
    { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.renderer.arn}:*" },
    { Effect = "Allow", Action = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"], Resource = "*" }
  ] })
}

resource "aws_lambda_function" "renderer" {
  #checkov:skip=CKV_AWS_116 reason: The stream mapping sends exhausted deliveries to its failure queue.
  #checkov:skip=CKV_AWS_117 reason: Regional S3 and DynamoDB access is scoped by the execution role.
  #checkov:skip=CKV_AWS_173 reason: Environment contains storage identifiers and local runtime settings.
  #checkov:skip=CKV_AWS_272 reason: Lambda code signing supports ZIP packages. Release jobs pin the container to an immutable ECR digest.
  package_type = "Image"
  image_uri    = var.image_uri
  image_config { command = ["dist/apps/finishWorkers/main.audio"] }
  function_name                  = var.name
  role                           = aws_iam_role.renderer.arn
  architectures                  = ["x86_64"]
  memory_size                    = 2048
  timeout                        = 900
  reserved_concurrent_executions = 4
  tracing_config { mode = "Active" }
  ephemeral_storage { size = 10240 }
  environment {
    variables = { TRANSCRIPTS_BUCKET = var.bucket_name, TRANSCRIPTS_PREFIX = var.prefix, RUNTIME_ROLE = "recording-worker", DDB_TABLE_PREFIX = var.table_prefix, MEETING_TEMP_DIR = "/tmp/meetings" }
  }
  lifecycle {
    # The release job advances the code after Terraform creates the function.
    ignore_changes = [image_uri]
  }
  dead_letter_config { target_arn = aws_sqs_queue.failures.arn }
  depends_on = [aws_iam_role_policy.renderer]
}

resource "aws_iam_role_policy" "invoke" {
  role = var.bot_role_name
  name = var.name
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = "lambda:InvokeFunction", Resource = [aws_lambda_function.notes.arn, "${aws_lambda_function.notes.arn}:*", "${aws_lambda_function.renderer.arn}:*"] }
  ] })
}

output "function_name" { value = aws_lambda_function.renderer.function_name }
output "function_arns" { value = [aws_lambda_function.notes.arn, aws_lambda_function.renderer.arn] }
