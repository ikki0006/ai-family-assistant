-- One verified LINE identity and Access identity per member within a household.
CREATE TABLE family_members (
 id TEXT PRIMARY KEY NOT NULL, group_id TEXT NOT NULL, speaker TEXT NOT NULL, owner TEXT NOT NULL,
 UNIQUE(group_id, speaker), UNIQUE(group_id, owner),
 FOREIGN KEY(group_id,speaker) REFERENCES family_profiles(group_id,speaker) ON DELETE CASCADE
);
CREATE TABLE calendar_grants (
 state TEXT PRIMARY KEY NOT NULL, group_id TEXT NOT NULL, owner TEXT NOT NULL,
 provider TEXT NOT NULL, proof TEXT NOT NULL, member TEXT REFERENCES family_members(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL, UNIQUE(group_id, owner)
);
CREATE TABLE google_connections (
 id TEXT PRIMARY KEY NOT NULL, member TEXT NOT NULL REFERENCES family_members(id) ON DELETE CASCADE,
 subject TEXT NOT NULL UNIQUE, email TEXT NOT NULL, token TEXT NOT NULL, writable INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE user_calendars (
 ref TEXT PRIMARY KEY NOT NULL, connection TEXT NOT NULL REFERENCES google_connections(id) ON DELETE CASCADE,
 remote_id TEXT NOT NULL, label TEXT NOT NULL,
 sharing TEXT NOT NULL DEFAULT 'off' CHECK(sharing IN ('off','private','busy','details')),
 version INTEGER NOT NULL DEFAULT 1,
 UNIQUE(connection,remote_id)
);
