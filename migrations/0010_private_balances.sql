-- Private, user-reported snapshots. No family or conversation references.
CREATE TABLE private_balance_accounts (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL,
 display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 80),
 currency TEXT NOT NULL DEFAULT 'JPY' CHECK(currency = 'JPY'),
 UNIQUE(owner_id, id)
);
CREATE INDEX private_accounts_owner ON private_balance_accounts(owner_id);
CREATE TABLE private_balance_records (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 owner_id TEXT NOT NULL,
 account_id TEXT NOT NULL,
 balance_yen INTEGER NOT NULL CHECK(typeof(balance_yen) = 'integer' AND balance_yen BETWEEN -9007199254740991 AND 9007199254740991),
 as_of TEXT NOT NULL,
 recorded_at TEXT NOT NULL,
 idempotency_key TEXT NOT NULL,
 UNIQUE(owner_id, idempotency_key),
 FOREIGN KEY(owner_id, account_id) REFERENCES private_balance_accounts(owner_id, id)
);
CREATE INDEX private_balances_latest ON private_balance_records(owner_id, account_id, as_of DESC, sequence DESC);
