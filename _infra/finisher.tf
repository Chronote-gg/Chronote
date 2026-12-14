variable "ENABLE_FINISHER_INDEX" {
  description = "Provision the MeetingHistory lifecycle index. Leave it enabled when rolling back indexed reads."
  type        = bool
  default     = false
}

variable "USE_FINISHER_INDEX" {
  description = "Use the lifecycle index for discovery after it is ACTIVE. Disable and redeploy to return to full scans."
  type        = bool
  default     = false

  validation {
    condition     = !var.USE_FINISHER_INDEX || var.ENABLE_FINISHER_INDEX
    error_message = "Indexed reads require ENABLE_FINISHER_INDEX."
  }
}
