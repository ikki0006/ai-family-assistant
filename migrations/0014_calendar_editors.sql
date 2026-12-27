-- Existing connections stay read-only in LINE until an explicit opt-in.
ALTER TABLE user_calendars ADD COLUMN editors TEXT NOT NULL DEFAULT 'none'
 CHECK (editors IN ('none','owner','family') AND (editors='none' OR sharing='details'));
UPDATE user_calendars SET sharing='off',version=version+1 WHERE sharing='private';
