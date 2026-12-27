-- Only a confirmed Web selection can create a family_members row.
CREATE TABLE family_link_codes (
 group_id TEXT NOT NULL, owner TEXT NOT NULL, code TEXT NOT NULL,
 name TEXT NOT NULL, expires INTEGER NOT NULL, speaker TEXT,
 PRIMARY KEY(group_id, owner), UNIQUE(group_id, code),
 FOREIGN KEY(group_id,speaker) REFERENCES family_profiles(group_id,speaker) ON DELETE CASCADE
);
DELETE FROM calendar_grants WHERE provider='line';
