ALTER TABLE private_balance_accounts ADD COLUMN moneytree TEXT CHECK(moneytree IS NULL OR json_valid(moneytree));
CREATE UNIQUE INDEX family_moneytree_account ON private_balance_accounts(family_group,moneytree) WHERE moneytree IS NOT NULL;
ALTER TABLE private_balance_records ADD COLUMN source TEXT NOT NULL DEFAULT 'user_reported' CHECK(source IN ('user_reported','moneytree'));
ALTER TABLE private_balance_records ADD COLUMN observed_at TEXT;
ALTER TABLE private_balance_records ADD COLUMN source_updated_at TEXT;
