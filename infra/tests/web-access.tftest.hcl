mock_provider "cloudflare" {}

variables {
  account_id        = "00000000000000000000000000000000"
  workers_subdomain = "fictional"
  worker_name       = "example"
}

run "disabled_by_default" {
  command = plan
  assert {
    condition     = length(cloudflare_zero_trust_access_application.web) == 0
    error_message = "Web Access must be opt-in."
  }
}

run "web_only_for_family" {
  command = plan
  variables {
    web_access = {
      google_idp_id = "00000000-0000-0000-0000-000000000000"
      emails        = ["one@example.test", "two@example.test"]
    }
  }
  assert {
    condition = (
      cloudflare_zero_trust_access_application.web[0].domain == "example.fictional.workers.dev/app" &&
      length(cloudflare_zero_trust_access_application.web[0].policies[0].include) == 2 &&
      length(cloudflare_zero_trust_access_application.balances) == 0
    )
    error_message = "Allow both Web members without activating MCP."
  }
}
