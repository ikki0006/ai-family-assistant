# Optional. The Google IdP and its client secret stay outside Terraform state.
variable "balance_access" {
  type = object({
    google_idp_id = string
    email         = optional(string)
    emails        = optional(set(string))
  })
  default   = null
  sensitive = true
  validation {
    condition = var.balance_access == null ? true : (
      can(regex("^[0-9a-fA-F-]{36}$", var.balance_access.google_idp_id)) && (
        var.balance_access.emails == null ? (
          var.balance_access.email != null && can(regex("^[^@,[:space:]]+@[^@,[:space:]]+\\.[^@,[:space:]]+$", var.balance_access.email))
          ) : (
          var.balance_access.email == null && length(var.balance_access.emails) >= 1 &&
          alltrue([for email in var.balance_access.emails : can(regex("^[^@,[:space:]]+@[^@,[:space:]]+\\.[^@,[:space:]]+$", email))]) &&
          length(toset([for email in var.balance_access.emails : lower(email)])) == length(var.balance_access.emails)
        )
      )
    )
    error_message = "Specify a nonempty MCP email allowlist (or one legacy email) and the Google Access IdP UUID."
  }
}

resource "cloudflare_zero_trust_access_application" "balances" {
  count      = nonsensitive(var.balance_access != null) ? 1 : 0
  account_id = var.account_id
  name       = "${var.worker_name} family MCP"
  type       = "self_hosted"
  domain     = "${cloudflare_worker.bot.name}.${var.workers_subdomain}.workers.dev/mcp"

  allowed_idps         = [var.balance_access.google_idp_id]
  app_launcher_visible = false
  policies = [{
    name       = "MCP owner only"
    precedence = 1
    decision   = "allow"
    include    = [for email in(var.balance_access.emails == null ? toset([var.balance_access.email]) : var.balance_access.emails) : { email = { email = email } }]
  }]
  oauth_configuration = {
    enabled = true
    dynamic_client_registration = {
      enabled                = true
      allow_any_on_localhost = false
      allow_any_on_loopback  = false
      allowed_uris           = ["https://chatgpt.com/connector/oauth/*", "https://claude.ai/api/mcp/auth_callback"]
    }
  }
}

output "balance_access_aud" {
  value = one(cloudflare_zero_trust_access_application.balances[*].aud)
}
