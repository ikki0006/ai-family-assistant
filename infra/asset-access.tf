# Optional. The Google IdP and its client secret stay outside Terraform state.
variable "asset_access" {
  type = object({
    google_idp_id = string
    email         = string
    redirect_uri  = string
  })
  default   = null
  sensitive = true
  validation {
    condition = var.asset_access == null ? true : (
      can(regex("^https://[^/*?#[:space:]]+/[^*#[:space:]]+$", var.asset_access.redirect_uri)) &&
      can(regex("^[^@[:space:]]+@[^@[:space:]]+$", var.asset_access.email)) &&
      can(regex("^[0-9a-fA-F-]{36}$", var.asset_access.google_idp_id))
    )
    error_message = "Specify one exact HTTPS callback, an owner email and the Google Access IdP UUID."
  }
}

resource "cloudflare_zero_trust_access_application" "asset_mcp" {
  count      = nonsensitive(var.asset_access != null) ? 1 : 0
  account_id = var.account_id
  name       = "${var.worker_name} asset MCP"
  type       = "self_hosted"
  domain     = "${cloudflare_worker.bot.name}.${var.workers_subdomain}.workers.dev/asset-mcp"

  allowed_idps         = [var.asset_access.google_idp_id]
  app_launcher_visible = false
  policies = [{
    name       = "MCP owner only"
    precedence = 1
    decision   = "allow"
    include    = [{ email = { email = var.asset_access.email } }]
  }]
  oauth_configuration = {
    enabled = true
    dynamic_client_registration = {
      enabled                = true
      allow_any_on_localhost = false
      allow_any_on_loopback  = false
      allowed_uris           = [var.asset_access.redirect_uri]
    }
  }
}

output "asset_access_aud" {
  value = one(cloudflare_zero_trust_access_application.asset_mcp[*].aud)
}

output "asset_mcp_resource" {
  value = nonsensitive(var.asset_access == null) ? null : "https://${cloudflare_worker.bot.name}.${var.workers_subdomain}.workers.dev/asset-mcp"
}
