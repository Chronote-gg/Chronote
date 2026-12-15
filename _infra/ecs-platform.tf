variable "ECS_CPU_ARCHITECTURE" {
  description = "Linux Fargate architecture for the app and its sidecars. Change on its own after Sandbox qualification. Finish workers stay on x86."
  type        = string
  default     = "X86_64"

  validation {
    condition     = contains(["X86_64", "ARM64"], var.ECS_CPU_ARCHITECTURE)
    error_message = "Choose X86_64 or ARM64 for the ECS application."
  }
}

locals {
  # ARM releases check the remote image config by digest, even on a tag hit.
  ecs_image_inspection = var.ECS_CPU_ARCHITECTURE == "ARM64" ? ["ecr:GetDownloadUrlForLayer"] : []
}
