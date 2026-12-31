CREATE TRIGGER IF NOT EXISTS freeze_spending_before_cards
 BEFORE INSERT ON family_asset_spending BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS freeze_spending_updates
 BEFORE UPDATE ON family_asset_spending BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS freeze_spending_deletions
 BEFORE DELETE ON family_asset_spending BEGIN SELECT RAISE(IGNORE); END;

CREATE TABLE IF NOT EXISTS family_asset_cards (
 group_id TEXT NOT NULL,
 card_id TEXT NOT NULL CHECK(length(card_id)=32),
 alias TEXT NOT NULL,
 PRIMARY KEY(group_id,card_id),
 UNIQUE(group_id,alias)
);
CREATE TABLE IF NOT EXISTS family_asset_spending_cards (
 group_id TEXT NOT NULL,
 month TEXT NOT NULL,
 card_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 source TEXT NOT NULL,
 complete INTEGER NOT NULL CHECK(complete IN (0,1)),
 entries TEXT NOT NULL CHECK(json_type(entries)='array'),
 PRIMARY KEY(group_id,month,card_id),
 FOREIGN KEY(group_id,card_id) REFERENCES family_asset_cards(group_id,card_id)
);

CREATE TABLE IF NOT EXISTS spending_cards_migration (verified INTEGER PRIMARY KEY CHECK(verified=1));

/* One-off alias matching preserves the old statement label. */
CREATE VIEW IF NOT EXISTS spending_card_import AS
 WITH RECURSIVE labels(group_id,source,remaining,folded) AS (
   SELECT DISTINCT group_id,source,source,''
   FROM family_asset_spending WHERE NOT EXISTS(SELECT 1 FROM spending_cards_migration)
   UNION ALL
   SELECT group_id,source,substr(remaining,2),
    folded || CASE WHEN unicode(remaining) BETWEEN 65281 AND 65374
     THEN char(unicode(remaining)-65248) ELSE substr(remaining,1,1) END
   FROM labels WHERE length(remaining)>0
 )
 SELECT group_id,source,
  CASE WHEN lower(replace(replace(replace(trim(folded),' ',''),'　',''),'ｶｰﾄﾞ','カード'))
   IN ('paypay','paypaycard','paypayカード') THEN 'PayPayカード' ELSE source END AS alias
 FROM labels WHERE length(remaining)=0;

INSERT INTO family_asset_cards(group_id,card_id,alias)
 SELECT group_id,lower(hex(randomblob(16))),alias FROM spending_card_import
 WHERE 1 GROUP BY group_id,alias ON CONFLICT(group_id,alias) DO NOTHING;

INSERT INTO family_asset_spending_cards(group_id,month,card_id,version,source,complete,entries)
 SELECT old.group_id,old.month,c.card_id,old.version,old.source,old.complete,old.entries
 FROM family_asset_spending old JOIN spending_card_import i USING(group_id,source)
 JOIN family_asset_cards c USING(group_id,alias)
 WHERE 1 ON CONFLICT(group_id,month,card_id) DO NOTHING;

/* Reject incomplete or inconsistent copies. Later runs preserve edits. */
INSERT INTO spending_cards_migration(verified)
 SELECT CASE WHEN (SELECT count(*) FROM family_asset_spending)=(SELECT count(*) FROM family_asset_spending_cards)
 AND NOT EXISTS(
   SELECT 1 FROM family_asset_spending old
   LEFT JOIN spending_card_import i USING(group_id,source)
   LEFT JOIN family_asset_cards c USING(group_id,alias)
   LEFT JOIN family_asset_spending_cards s
    ON s.group_id=old.group_id AND s.month=old.month AND s.card_id=c.card_id
   WHERE s.card_id IS NULL OR s.source<>old.source OR s.version<>old.version
    OR s.complete<>old.complete OR s.entries<>old.entries
 ) THEN 1 ELSE 0 END
 WHERE NOT EXISTS (SELECT 1 FROM spending_cards_migration);
DROP VIEW spending_card_import;
