-- Metadata belongs to exactly one account or immutable snapshot.
ALTER TABLE private_balance_accounts ADD COLUMN profile TEXT CHECK(profile IS NULL OR json_valid(profile));
ALTER TABLE private_balance_accounts ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE private_balance_records ADD COLUMN details TEXT CHECK(details IS NULL OR json_valid(details));
ALTER TABLE private_balance_accounts ADD COLUMN family_group TEXT;
