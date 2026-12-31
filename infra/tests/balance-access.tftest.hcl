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
    }
  }
  assert {
    condition     = cloudflare_zero_trust_access_application.balances[0].domain == "example.fictional.workers.dev/mcp" && cloudflare_zero_trust_access_application.balances[0].oauth_configuration.enabled
    error_message = "Protect the MCP path only with Managed OAuth."
  }
  assert {
    condition     = toset(cloudflare_zero_trust_access_application.balances[0].oauth_configuration.dynamic_client_registration.allowed_uris) == toset(["https://chatgpt.com/connector/oauth/*", "https://claude.ai/api/mcp/auth_callback"]) && !cloudflare_zero_trust_access_application.balances[0].oauth_configuration.dynamic_client_registration.allow_any_on_loopback && !cloudflare_zero_trust_access_application.balances[0].oauth_configuration.dynamic_client_registration.allow_any_on_localhost
    error_message = "Allow only the ChatGPT connector callback path and exact Claude callback."
  }
  assert {
    condition     = one(one(cloudflare_zero_trust_access_application.balances[0].policies).include).email.email == var.balance_access.email && one(cloudflare_zero_trust_access_application.balances[0].allowed_idps) == var.balance_access.google_idp_id
    error_message = "Keep the configured owner and Google IdP."
  }
}


run "mcp_family" {
  command = plan
  variables {
    balance_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      emails        = ["owner@example.test", "other@example.test"]
    }
  }
  assert {
    condition     = toset([for rule in one(cloudflare_zero_trust_access_application.balances[0].policies).include : rule.email.email]) == var.balance_access.emails
    error_message = "Allow exactly the configured family members."
  }
  assert {
    condition     = length(cloudflare_zero_trust_access_application.web) == 0
    error_message = "MCP membership does not activate Web access."
  }
}

run "reject_empty_members" {
  command = plan
  variables {
    balance_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      emails        = []
    }
  }
  expect_failures = [var.balance_access]
}

run "reject_ambiguous_members" {
  command = plan
  variables {
    balance_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      email         = "owner@example.test"
      emails        = ["other@example.test"]
    }
  }
  expect_failures = [var.balance_access]
}
