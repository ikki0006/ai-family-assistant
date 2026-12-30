CREATE UNIQUE INDEX family_moneytree_account_id
ON private_balance_accounts(family_group, json_extract(moneytree, '$.moneytree_account_id'))
WHERE moneytree IS NOT NULL;
