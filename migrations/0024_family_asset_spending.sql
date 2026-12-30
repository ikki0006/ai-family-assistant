CREATE TABLE family_asset_spending (
 group_id TEXT NOT NULL,
 month TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 source TEXT NOT NULL,
 complete INTEGER NOT NULL CHECK(complete IN (0,1)),
 entries TEXT NOT NULL CHECK(json_type(entries)='array'),
 PRIMARY KEY(group_id,month)
);
