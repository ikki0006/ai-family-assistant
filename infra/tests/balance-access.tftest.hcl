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
  assert {
    condition     = one(cloudflare_zero_trust_access_application.balances[0].oauth_configuration.dynamic_client_registration.allowed_uris) == var.balance_access.redirect_uri
    error_message = "Existing single callback configuration must remain unchanged."
  }
}

run "keep_original_callback_during_reconnection" {
  command = plan
  variables {
    balance_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      email         = "owner@example.test"
      redirect_uri  = "https://chatgpt.com/connector/oauth/original"
      additional_redirect_uris = [
        "https://chatgpt.com/connector/oauth/second",
        "https://chatgpt.com/connector/oauth/second"
      ]
    }
  }
  assert {
    condition     = toset(cloudflare_zero_trust_access_application.balances[0].oauth_configuration.dynamic_client_registration.allowed_uris) == toset([var.balance_access.redirect_uri, "https://chatgpt.com/connector/oauth/second"])
    error_message = "Keep both approved callbacks."
  }
}

run "reject_wildcard_callback" {
  command = plan
  variables {
    balance_access = {
      google_idp_id            = "00000000-0000-0000-0000-000000000000"
      email                    = "owner@example.test"
      redirect_uri             = "https://chatgpt.com/connector/oauth/original"
      additional_redirect_uris = ["https://chatgpt.com/connector/oauth/*"]
    }
  }
  expect_failures = [var.balance_access]
}
