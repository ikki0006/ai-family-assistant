mock_provider "cloudflare" {}

variables {
  account_id        = "00000000000000000000000000000000"
  workers_subdomain = "fictional"
  worker_name       = "example"
}

run "disabled_by_default" {
  command = plan
  variables {
    balance_access = null
  }
  assert {
    condition     = length(cloudflare_zero_trust_access_application.balances) == 0
    error_message = "Access must be opt-in."
  }
}

run "mcp_only" {
  command = plan
  variables {
    balance_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      email         = "owner@example.test"
      redirect_uri  = "https://chatgpt.com/connector/oauth/example"
    }
  }
  assert {
    condition     = cloudflare_zero_trust_access_application.balances[0].domain == "example.fictional.workers.dev/mcp" && cloudflare_zero_trust_access_application.balances[0].oauth_configuration.enabled
    error_message = "Protect the MCP path only with Managed OAuth."
  }
}
