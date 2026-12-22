# Supply the account-specific R2 endpoint at init. See docs/deployment.md.
terraform {
  backend "s3" {
    bucket                      = "ai-family-assistant-tfstate"
    key                         = "production/terraform.tfstate"
    region                      = "auto"
    use_lockfile                = true
    use_path_style              = true
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }
}
