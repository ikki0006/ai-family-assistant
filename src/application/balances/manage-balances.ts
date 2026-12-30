import { bankTotals } from "../../domain/assets/household-import";
import { shiftMonth } from "../../domain/assets/spending";
import { type Profile, validLabel } from "../../domain/assets/value";
import {
	BalanceError,
	type BalanceInput,
	type BalanceRepository,
	type MoneytreeEntry,
	type MoneytreeLink,
	type MonthlyImport,
} from "../ports/balances";

export function balanceDate(value: string): string {
	const match =
		/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
	if (!match || !Number.isFinite(Date.parse(value))) throw new BalanceError("invalid_datetime");
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
	if (year < 100 || month < 1 || month > 12 || day < 1 || day > days || /T24:/.test(value))
		throw new BalanceError("invalid_datetime");
	const normalized = new Date(value).toISOString();
	if (!/^\d{4}-/.test(normalized)) throw new BalanceError("invalid_datetime");
	return normalized;
}
export function manageBalances(repo: BalanceRepository, owner: string) {
	if (!owner) throw new BalanceError("unauthorized");
	return {
		createAccount(name: string, profile?: Profile, moneytree?: MoneytreeLink, id?: string) {
			const display = name.trim();
			if (!display || display.length > 80) throw new BalanceError("invalid_display_name");
			if (profile && !validLabel(profile)) throw new BalanceError("invalid_profile");
			return repo.create(owner, display, profile, moneytree, id);
		},
		setMoneytreeLink: (id: string, version: number, link: MoneytreeLink | null) =>
			repo.link(id, version, link),
		syncMoneytree(observedAt: string, entries: MoneytreeEntry[]) {
			const observed = balanceDate(observedAt);
			const accounts = new Set<string>();
			const links = new Set<number>();
			if (!entries.length || entries.length > 20) throw new BalanceError("invalid_batch");
			const normalized = entries.map((entry) => {
				const key = entry.moneytree.moneytree_account_id;
				if (accounts.has(entry.account_id) || links.has(key))
					throw new BalanceError("duplicate_account");
				accounts.add(entry.account_id);
				links.add(key);
				if (!Number.isSafeInteger(entry.balance_yen)) throw new BalanceError("invalid_amount");
				if (entry.source_updated_at === undefined) return entry;
				const updated = balanceDate(entry.source_updated_at);
				if (updated > observed) throw new BalanceError("invalid_datetime");
				return { ...entry, source_updated_at: updated };
			});
			return repo.sync(observed, normalized);
		},
		listAccounts: () => repo.accounts(),
		proposeHousehold: (input: MonthlyImport) => proposeHousehold(repo, input),
		recordBalance(input: BalanceInput) {
			if (!Number.isSafeInteger(input.balance_yen)) throw new BalanceError("invalid_amount");
			if (!/^[A-Za-z0-9_-]{8,128}$/.test(input.idempotency_key))
				throw new BalanceError("invalid_idempotency_key");
			return repo.record(owner, { ...input, as_of: balanceDate(input.as_of) });
		},
		history(account: string, from: string, to: string, limit: number) {
			const start = balanceDate(from);
			const end = balanceDate(to);
			if (start > end || !Number.isInteger(limit) || limit < 1 || limit > 100)
				throw new BalanceError("invalid_history_range");
			return repo.history(account, start, end, limit);
		},
		async summary() {
			const accounts = await repo.latest();
			const sources = new Set(accounts.flatMap(({ record }) => (record ? [record.source] : [])));
			const hasRecords = sources.size > 0;
			const complete = hasRecords && accounts.every((entry) => entry.record !== null);
			const total = accounts.reduce(
				(sum, entry) => sum + BigInt(entry.record?.balance_yen ?? 0),
				0n,
			);
			return {
				accounts,
				currency: "JPY",
				total_yen: hasRecords ? total.toString() : null,
				complete,
				total_encoding: "decimal_integer_string",
				source: sources.size > 1 ? "mixed" : ([...sources][0] ?? null),
				bank_verified: false,
				note: accounts.some((entry) => entry.invalid)
					? "要訂正。分類と金額の符号が合わない口座（invalid=true）を除外しています。資産画面で確認してください。"
					: !hasRecords
						? "集計できる記録がありません。"
						: complete
							? "各口座の最新記録を合計しています。基準日時は口座ごとに異なります。"
							: "未記録の口座を除いた暫定合計です。",
			};
		},
	};
}

async function proposeHousehold(repo: BalanceRepository, input: MonthlyImport) {
	const observed = balanceDate(input.observed_at);
	const current = new Date(Date.parse(observed) + 32400000).toISOString().slice(0, 7);
	if (input.month !== shiftMonth(current, -1)) throw new BalanceError("invalid_period");
	const eligible = (await repo.accounts()).filter(
		(r) =>
			r.profile.included &&
			r.profile.plan === "通常" &&
			r.profile.category === "預貯金" &&
			r.moneytree,
	);
	const incoming = new Map(input.accounts.map((a) => [a.account_id, a]));
	if (
		!eligible.length ||
		incoming.size !== input.accounts.length ||
		incoming.size !== eligible.length
	)
		throw new BalanceError("incomplete_sources");
	for (const row of eligible) {
		const a = incoming.get(row.id);
		if (
			a?.account_currency !== "JPY" ||
			a.moneytree.moneytree_account_id !== row.moneytree?.moneytree_account_id ||
			a.moneytree.institution_entity_key !== row.moneytree.institution_entity_key
		)
			throw new BalanceError("unmatched");
	}
	const totals = bankTotals(
		input.month,
		input.accounts.map((a) => a.transactions),
		input.transaction_count,
		input.summary_yen,
	);
	if (!totals) throw new BalanceError("invalid_transactions");
	const saved = await repo.propose(input.month, observed, totals, eligible);
	const state =
		totals.unresolved || saved === "already_recorded"
			? saved
			: saved === "pending"
				? "calculated"
				: "already_calculated";
	return {
		state,
		month: input.month,
		transactions: totals.count,
		unresolved: totals.unresolved,
		summary_available: totals.summary !== null,
	};
}
