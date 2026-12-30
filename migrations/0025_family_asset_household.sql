CREATE TABLE family_asset_household (
 group_id TEXT NOT NULL,
 month TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 income INTEGER CHECK(income>=0),
 consumption INTEGER CHECK(consumption>=0),
 PRIMARY KEY(group_id,month)
);
