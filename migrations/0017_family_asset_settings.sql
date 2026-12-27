CREATE TABLE family_asset_settings (
  group_id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  target_yen INTEGER CHECK (target_yen > 0),
  target_month TEXT,
  report INTEGER NOT NULL CHECK (report IN (0,1)),
  CHECK ((target_yen IS NULL) = (target_month IS NULL))
);
