CREATE TABLE family_asset_funds (
 group_id TEXT PRIMARY KEY NOT NULL,
 version INTEGER NOT NULL CHECK(version > 0),
 goals TEXT NOT NULL CHECK(json_type(goals)='array')
);
