variable "SANDBOX_TUNNEL_ID" {
  description = "Existing locally managed Cloudflare tunnel for the Sandbox ECS connector."
  type        = string
  default     = ""

  validation {
    condition = (
      var.environment != "sandbox" ||
      var.API_DOMAIN != "api.sandbox.chronote.gg" ||
      var.ENABLE_API_ALB ||
      var.SANDBOX_TUNNEL_ID != ""
    )
    error_message = "Supply the Sandbox tunnel ID before planning with the Sandbox API ALB disabled."
  }

  validation {
    condition = var.SANDBOX_TUNNEL_ID == "" || (
      var.environment == "sandbox" &&
      var.API_DOMAIN == "api.sandbox.chronote.gg" &&
      can(regex("^[0-9a-f-]{36}$", var.SANDBOX_TUNNEL_ID)) &&
      can(regex("^arn:aws:secretsmanager:us-east-1:079358094174:secret:meeting-notes-sandbox/cloudflare-tunnel-trial-[A-Za-z0-9]{6}$", var.SANDBOX_TUNNEL_SECRET_ARN))
    )
    error_message = "The existing Cloudflare tunnel and connector secret are only for the reviewed Sandbox API."
  }
}

variable "SANDBOX_TUNNEL_SECRET_ARN" {
  description = "ARN of the existing, task-execution-role-scoped Sandbox connector secret. Never pass the credential itself."
  type        = string
  default     = ""
}

locals {
  sandbox_tunnel_enabled = var.environment == "sandbox" && var.SANDBOX_TUNNEL_ID != ""
  sandbox_tunnel_active  = local.sandbox_tunnel_enabled && !var.ENABLE_API_ALB
  sandbox_tunnel_origin  = "chronote-sandbox-tunnel.basicbit.net"
  sandbox_tunnel_app_health = {
    command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:3001/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
    interval    = 30
    timeout     = 5
    retries     = 3
    startPeriod = 300
  }
  sandbox_tunnel_container = {
    name      = "cloudflared"
    image     = "docker.io/cloudflare/cloudflared@sha256:a402a90577df31aa392dbce73d056ece0fe9083642eeefff28a5a94656e9e4a2"
    cpu       = 64
    memory    = 128
    essential = false
    dependsOn = [{ containerName = "${local.name_prefix}-bot", condition = "HEALTHY" }]
    command   = ["tunnel", "--no-autoupdate", "run", "--url", "http://127.0.0.1:3001", var.SANDBOX_TUNNEL_ID]
    secrets   = [{ name = "TUNNEL_CRED_CONTENTS", valueFrom = var.SANDBOX_TUNNEL_SECRET_ARN }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = local.app_log_group_name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "cloudflared"
      }
    }
    restartPolicy = { enabled = true, restartAttemptPeriod = 60 }
  }
}

resource "aws_cloudfront_distribution" "sandbox_tunnel_api" {
  #checkov:skip=CKV_AWS_305:API must forward the original root path without rewriting to a default index.
  #checkov:skip=CKV_AWS_86:Sandbox API keeps existing app logging. This test edge creates no second access-log pipeline.
  #checkov:skip=CKV_AWS_310:Only the Sandbox tunnel can serve this API. Parking intentionally leaves no origin.
  #checkov:skip=CKV_AWS_374:Sandbox tests must remain accessible to authorized testers without geographic filtering.
  #checkov:skip=CKV_AWS_68:Sandbox requests go through the Cloudflare edge. No second paid WAF is added to this test route.
  #checkov:skip=CKV2_AWS_47:This Sandbox-only distribution does not add a separate AWS Web ACL.
  #checkov:skip=CKV2_AWS_32:Uses AWS Managed-SecurityHeadersPolicy. Checkov cannot follow the AWS-managed policy ID.
  count               = local.sandbox_tunnel_enabled ? 1 : 0
  enabled             = true
  aliases             = [var.API_DOMAIN]
  comment             = "Chronote Sandbox API through its Cloudflare Tunnel"
  price_class         = "PriceClass_100"
  is_ipv6_enabled     = true
  wait_for_deployment = true

  origin {
    domain_name = local.sandbox_tunnel_origin
    origin_id   = "sandbox-cloudflare-tunnel"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  default_cache_behavior {
    allowed_methods            = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods             = ["GET", "HEAD"]
    target_origin_id           = "sandbox-cloudflare-tunnel"
    viewer_protocol_policy     = "https-only"
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # CachingDisabled
    origin_request_policy_id   = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
    response_headers_policy_id = "67f7725c-6f97-4210-82d7-5512b31e9d03" # SecurityHeadersPolicy
  }

  dynamic "custom_error_response" {
    for_each = toset([500, 502, 503, 504])
    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = local.api_cert_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  depends_on = [aws_acm_certificate_validation.api_cert]
}
