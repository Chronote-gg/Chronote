variable "ENABLE_API_ALB" {
  description = "Provision the public API ALB. Production can retire it only after a verified tunnel cutover."
  type        = bool
  default     = true

  validation {
    condition     = var.ENABLE_API_ALB || var.API_DOMAIN != ""
    error_message = "API_DOMAIN must be set when ENABLE_API_ALB is false, because api_base_url has nothing else to resolve to."
  }
}

locals {
  # Must be "" and never null when the ALB is absent, because api_base_url
  # interpolates it. coalesce() is wrong here: it rejects empty strings as well
  # as nulls, so it cannot return "". Same length() guard as local.api_cert_arn.
  api_alb_dns_name  = length(aws_lb.api_alb) > 0 ? aws_lb.api_alb[0].dns_name : ""
  api_tunnel_active = local.sandbox_tunnel_active || local.production_tunnel_active
  api_tunnel_edge   = one(concat(aws_cloudfront_distribution.sandbox_tunnel_api, aws_cloudfront_distribution.production_tunnel_api))
}

variable "ENABLE_API_ALB_DELETION_PROTECTION" {
  description = "Deletion protection on the API ALB. Must be false before ENABLE_API_ALB can be flipped off, or the destroy is refused."
  type        = bool
  default     = true
}

data "aws_route53_zone" "api_hosted_zone" {
  count = var.API_DOMAIN != "" && var.HOSTED_ZONE_NAME != "" ? 1 : 0
  name  = var.HOSTED_ZONE_NAME
}

resource "aws_acm_certificate" "api_cert" {
  count             = var.API_DOMAIN != "" && var.HOSTED_ZONE_NAME != "" && var.API_CERT_ARN == "" ? 1 : 0
  domain_name       = var.API_DOMAIN
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "api_cert_validation" {
  for_each = var.API_DOMAIN != "" && var.HOSTED_ZONE_NAME != "" && var.API_CERT_ARN == "" ? {
    (var.API_DOMAIN) = one(aws_acm_certificate.api_cert[0].domain_validation_options)
  } : {}

  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  zone_id = data.aws_route53_zone.api_hosted_zone[0].zone_id
  records = [each.value.resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "api_cert" {
  count                   = var.API_DOMAIN != "" && var.HOSTED_ZONE_NAME != "" && var.API_CERT_ARN == "" ? 1 : 0
  certificate_arn         = aws_acm_certificate.api_cert[0].arn
  validation_record_fqdns = [for r in aws_route53_record.api_cert_validation : r.fqdn]
}

resource "aws_security_group" "api_alb_sg" {
  #checkov:skip=CKV2_AWS_5: Attached to aws_lb.api_alb via a count-indexed reference, which checkov's graph does not resolve. Unattached while the ALB is parked.
  # Deliberately not gated on ENABLE_API_ALB. Security groups are free, and the
  # ECS service SG holds an inline ingress rule referencing this one: an inline
  # rule block that stops being emitted is treated by the AWS provider as
  # unmanaged rather than removed, so the reference would survive and block this
  # group's deletion with a DependencyViolation. Only the billable ALB is gated.
  name_prefix = "${local.name_prefix}-api-alb-"
  description = "ALB SG for ${local.name_prefix} API"
  vpc_id      = aws_vpc.app_vpc.id

  #checkov:skip=CKV_AWS_260: HTTP is enabled only to redirect to HTTPS.
  ingress {
    description = "Allow HTTP"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "Allow HTTPS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    description = "Allow ALB to reach ECS tasks"
    from_port   = 3001
    to_port     = 3001
    protocol    = "tcp"
    cidr_blocks = ["10.0.0.0/16"]
  }
}

resource "aws_lb" "api_alb" {
  #checkov:skip=CKV2_AWS_28: WAF not enabled yet; revisit before public launch.
  count                      = var.ENABLE_API_ALB ? 1 : 0
  name                       = "${local.name_prefix}-api"
  internal                   = false
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.api_alb_sg.id]
  subnets                    = [aws_subnet.app_public_subnet_1.id, aws_subnet.app_public_subnet_2.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = var.ENABLE_API_ALB_DELETION_PROTECTION

  # Iterating the bucket's own count list, like the load_balancer block in
  # main.tf does, so the block is absent rather than present-and-disabled when
  # ENABLE_ALB_ACCESS_LOGS is off. A static block would index a bucket that does
  # not exist, which fails at plan time no matter what enabled is set to.
  #
  # Checkov passes CKV_AWS_91 off the presence of this block, so a green scan is
  # not evidence that access logging is actually on. Whether it is on depends on
  # ENABLE_ALB_ACCESS_LOGS, which defaults to false.
  dynamic "access_logs" {
    for_each = aws_s3_bucket.alb_access_logs
    content {
      bucket  = access_logs.value.id
      prefix  = local.alb_access_logs_prefix
      enabled = true
    }
  }

  # Elastic Load Balancing writes a test object when logging is turned on, which
  # fails unless the bucket policy is already in place.
  depends_on = [aws_s3_bucket_policy.alb_access_logs]
}

resource "aws_lb_target_group" "api_tg" {
  #checkov:skip=CKV_AWS_378: TLS terminates at the ALB; target group uses HTTP.
  count       = var.ENABLE_API_ALB ? 1 : 0
  name        = "${local.name_prefix}-api-tg"
  port        = 3001
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.app_vpc.id
  # ECS waits this long before stopping a draining task, which can still start meetings.
  deregistration_delay = 5

  health_check {
    path                = "/health"
    matcher             = "200-399"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_target_group" "api_spare_tg" {
  #checkov:skip=CKV_AWS_378: TLS terminates at the ALB; target group uses HTTP.
  count       = var.ENABLE_API_ALB ? 1 : 0
  name        = "${local.name_prefix}-api-spare"
  port        = 3001
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.app_vpc.id
  # Matches api_tg so whichever group serves drains in seconds.
  deregistration_delay = 5

  health_check {
    path                = "/health"
    matcher             = "200-399"
    interval            = 30
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener" "api_http" {
  #checkov:skip=CKV_AWS_2: HTTP listener only redirects to HTTPS.
  #checkov:skip=CKV_AWS_103: TLS enforcement handled on HTTPS listener.
  count             = var.ENABLE_API_ALB ? 1 : 0
  load_balancer_arn = aws_lb.api_alb[0].arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "api_https" {
  count             = var.ENABLE_API_ALB && var.API_DOMAIN != "" && (var.API_CERT_ARN != "" || var.HOSTED_ZONE_NAME != "") ? 1 : 0
  load_balancer_arn = aws_lb.api_alb[0].arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.API_CERT_ARN != "" ? var.API_CERT_ARN : aws_acm_certificate.api_cert[0].arn

  default_action {
    type = "forward"
    forward {
      target_group {
        arn    = aws_lb_target_group.api_tg[0].arn
        weight = 100
      }
      target_group {
        arn    = aws_lb_target_group.api_spare_tg[0].arn
        weight = 0
      }
      stickiness {
        enabled  = false
        duration = 1
      }
    }
  }

  # Weights set outside Terraform are kept, so an apply never moves live traffic.
  # Deployments do not change them either: deploy.cjs preflight refuses unless
  # full weight goes to the group the service is bound to.
  lifecycle {
    ignore_changes = [default_action]
  }
  depends_on = [aws_acm_certificate_validation.api_cert]
}

resource "aws_route53_record" "api_alias" {
  count = (var.ENABLE_API_ALB || local.api_tunnel_active) && var.API_DOMAIN != "" && var.HOSTED_ZONE_NAME != "" ? 1 : 0

  zone_id = data.aws_route53_zone.api_hosted_zone[0].zone_id
  name    = var.API_DOMAIN
  type    = "A"

  alias {
    name                   = local.api_tunnel_active ? local.api_tunnel_edge.domain_name : aws_lb.api_alb[0].dns_name
    zone_id                = local.api_tunnel_active ? local.api_tunnel_edge.hosted_zone_id : aws_lb.api_alb[0].zone_id
    evaluate_target_health = !local.api_tunnel_active
  }
}

output "api_alb_dns_name" {
  value = local.api_alb_dns_name
}

output "api_domain" {
  value = var.API_DOMAIN
}


output "deployment_routing" {
  value = {
    tunnel         = local.api_tunnel_active
    listener_arn   = length(aws_lb_listener.api_https) > 0 ? aws_lb_listener.api_https[0].arn : ""
    target_group_a = length(aws_lb_target_group.api_tg) > 0 ? aws_lb_target_group.api_tg[0].arn : ""
    target_group_b = length(aws_lb_target_group.api_spare_tg) > 0 ? aws_lb_target_group.api_spare_tg[0].arn : ""
  }
}
