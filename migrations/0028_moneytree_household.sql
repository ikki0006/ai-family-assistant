ALTER TABLE family_asset_household ADD COLUMN proposal TEXT CHECK(proposal IS NULL OR json_valid(proposal));
