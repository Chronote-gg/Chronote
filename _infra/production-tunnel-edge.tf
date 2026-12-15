resource "aws_cloudfront_function" "production_tunnel_viewer" {
  count   = local.production_tunnel_enabled ? 1 : 0
  name    = "${local.name_prefix}-api-viewer"
  runtime = "cloudfront-js-2.0"
  publish = true
  comment = "Restrict the API host and preserve the viewer IP for rate limits"
  code    = file("${path.module}/functions/production-tunnel-viewer.js")
}

resource "aws_cloudfront_distribution" "production_tunnel_api" {
  #checkov:skip=CKV_AWS_305: API routes include / and must not resolve to an index.
  #checkov:skip=CKV_AWS_86: No new IP or query-string retention. Aggregate route health is monitored separately.
  #checkov:skip=CKV_AWS_310: Fail back to the retained ALB through DNS. Origin groups cannot fail over API writes.
  #checkov:skip=CKV_AWS_374: The API serves authenticated clients worldwide.
  #checkov:skip=CKV_AWS_68: The dedicated Cloudflare host enforces mTLS and its WAF before the connector.
  #checkov:skip=CKV2_AWS_47: Cloudflare handles origin filtering. This route does not duplicate it with AWS WAF.
  #checkov:skip=CKV2_AWS_32: AWS Managed-SecurityHeadersPolicy is referenced by ID.
  count               = local.production_tunnel_enabled ? 1 : 0
  enabled             = true
  aliases             = [var.API_DOMAIN]
  comment             = "Chronote production API"
  is_ipv6_enabled     = false
  wait_for_deployment = true

  origin {
    domain_name         = local.production_tunnel_origin
    origin_id           = "production-tunnel"
    connection_attempts = 1

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      # Applies between response packets, not to the entire SSE stream.
      origin_read_timeout = 60

      origin_mtls_config {
        client_certificate_arn = var.PRODUCTION_TUNNEL_CLIENT_CERT_ARN
      }
    }
  }

  default_cache_behavior {
    allowed_methods            = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods             = ["GET", "HEAD"]
    target_origin_id           = "production-tunnel"
    viewer_protocol_policy     = "redirect-to-https"
    compress                   = false
    cache_policy_id            = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # CachingDisabled
    origin_request_policy_id   = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
    response_headers_policy_id = "67f7725c-6f97-4210-82d7-5512b31e9d03" # SecurityHeadersPolicy

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.production_tunnel_viewer[0].arn
    }
  }

  dynamic "custom_error_response" {
    for_each = toset([400, 403, 404, 405, 414, 416, 500, 501, 502, 503, 504])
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

  lifecycle {
    precondition {
      condition = (
        can(regex("^arn:aws:acm:us-east-1:${data.aws_caller_identity.current.account_id}:certificate/${local.production_tunnel_uuid}$", var.PRODUCTION_TUNNEL_CLIENT_CERT_ARN)) &&
        var.PRODUCTION_TUNNEL_CLIENT_CERT_ARN != local.api_cert_arn
      )
      error_message = "Supply a dedicated us-east-1 origin mTLS certificate in this account, separate from the API viewer certificate."
    }
  }

  depends_on = [aws_acm_certificate_validation.api_cert]
}

output "production_tunnel_edge" {
  description = "Connect here with the public API hostname and SNI for verification before DNS cutover."
  value       = one(aws_cloudfront_distribution.production_tunnel_api[*].domain_name)
}
