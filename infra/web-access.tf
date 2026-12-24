variable "web_access" {
  description = "Google IdP and family email allowlist for the read-only web portal"
  type = object({
    google_idp_id = string
    emails        = set(string)
  })
  default   = null
  sensitive = true
  validation {
    condition = var.web_access == null ? true : (
      can(regex("^[0-9a-fA-F-]{36}$", var.web_access.google_idp_id)) &&
      length(var.web_access.emails) >= 1 &&
      alltrue([for email in var.web_access.emails : can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", email))])
    )
    error_message = "Provide a Google IdP UUID and a nonempty family email allowlist."
  }
}

resource "cloudflare_zero_trust_access_application" "web" {
  count                = nonsensitive(var.web_access != null) ? 1 : 0
  account_id           = var.account_id
  name                 = "${var.worker_name} family web"
  type                 = "self_hosted"
  domain               = "${cloudflare_worker.bot.name}.${var.workers_subdomain}.workers.dev/app"
  allowed_idps         = [var.web_access.google_idp_id]
  app_launcher_visible = false
  policies = [{
    name       = "Family web only"
    precedence = 1
    decision   = "allow"
    include    = [for email in var.web_access.emails : { email = { email = email } }]
  }]
}

output "web_access_aud" {
  value = one(cloudflare_zero_trust_access_application.web[*].aud)
}
