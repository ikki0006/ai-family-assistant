# Optional. The Google IdP and its client secret stay outside Terraform state.
variable "balance_access" {
  type = object({
    google_idp_id            = string
    email                    = string
    redirect_uri             = string
    additional_redirect_uris = optional(list(string), [])
  })
  default   = null
  sensitive = true
  validation {
    condition = var.balance_access == null ? true : (
      can(regex("^https://[^/*?#[:space:]]+/[^*#[:space:]]+$", var.balance_access.redirect_uri)) &&
      alltrue([for uri in var.balance_access.additional_redirect_uris :
        can(regex("^https://chatgpt[.]com/connector/oauth/[A-Za-z0-9_-]+$", uri))
      ]) &&
      can(regex("^[^@[:space:]]+@[^@[:space:]]+$", var.balance_access.email)) &&
      can(regex("^[0-9a-fA-F-]{36}$", var.balance_access.google_idp_id))
    )
    error_message = "Specify an exact HTTPS callback, an owner email and the Google Access IdP UUID. Additional callbacks must be exact ChatGPT connector URLs without query strings."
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
    include    = [{ email = { email = var.balance_access.email } }]
  }]
  oauth_configuration = {
    enabled = true
    dynamic_client_registration = {
      enabled                = true
      allow_any_on_localhost = false
      allow_any_on_loopback  = false
      allowed_uris           = distinct(concat([var.balance_access.redirect_uri], var.balance_access.additional_redirect_uris))
    }
  }
}

output "balance_access_aud" {
  value = one(cloudflare_zero_trust_access_application.balances[*].aud)
}
