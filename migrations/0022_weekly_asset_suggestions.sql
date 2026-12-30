ALTER TABLE family_asset_settings ADD COLUMN weekly INTEGER NOT NULL DEFAULT 0 CHECK (weekly IN (0,1) AND weekly <= report);
