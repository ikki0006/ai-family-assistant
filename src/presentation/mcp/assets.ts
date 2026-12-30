import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { manageBalances } from "../../application/balances/manage-balances";
import {
	BalanceError,
	type BalanceRepository,
	type SyncResult,
} from "../../application/ports/balances";
import { flowTypes, purposes } from "../../domain/assets/household-import";
import { name, profile } from "../router/asset-profile";

import { options } from "./contract";
import { operationId } from "./operation";
import { failure, result as toolResult } from "./result";

function syncResult(data: SyncResult[]) {
	const saved = data.filter((r) => r.status === "saved").length;
	const already_saved = data.filter((r) => r.status === "already_saved").length;
	const rejected = data.length - saved - already_saved;
	const status = rejected === 0 ? "success" : rejected === data.length ? "error" : "partial";
	return toolResult(
		{
			data,
			bank_verified: false,
			counts: { saved, already_saved, rejected },
			...(rejected ? { code: "sync_incomplete" } : {}),
		},
		status,
	);
}

async function result<T>(
	work: () => Promise<T>,
	format: (data: T) => ReturnType<typeof toolResult> = (data) =>
		toolResult({ data, bank_verified: false }),
) {
	try {
		return format(await work());
	} catch (error) {
		const code = error instanceof BalanceError ? error.message : "balance_operation_failed";
		return failure(code, code);
	}
}
// Remove once the active ChatGPT connection has refreshed its pre-v2 tool schema.
// The old string slot can carry an explicit Moneytree ID only. Never match by nickname.
function cachedLink(value: unknown) {
	if (!value || typeof value !== "object" || !("account_nickname" in value)) return value;
	const { account_nickname, ...rest } = value;
	if (typeof account_nickname !== "string" || "moneytree_account_id" in rest) return value;
	const match = /^moneytree:id:([1-9][0-9]{0,15})$/.exec(account_nickname);
	return match ? { ...rest, moneytree_account_id: Number(match[1]) } : value;
}

export function registerBalanceTools(
	server: McpServer,
	repository: BalanceRepository,
	owner: string,
	group: string,
) {
	const scope = "家族共有の";
	const service = manageBalances(repository, owner);
	const link = z.strictObject({
		institution_entity_key: z
			.string()
			.trim()
			.min(1)
			.max(100)
			.regex(/^[a-zA-Z0-9_.-]+$/),
		moneytree_account_id: z
			.int()
			.positive()
			.describe(
				"Moneytreeの口座一覧にある各口座のid。金融機関の口座番号・愛称・集計行は使用禁止。",
			),
	});
	const moneytree = z.preprocess(cachedLink, link);
	const account = z.string().uuid();
	const date = z.iso
		.datetime({ offset: true })
		.describe(
			"タイムゾーン必須のISO 8601日時。日付のみなら年・時刻・タイムゾーンを本人に確認する。",
		);
	server.registerTool(
		"create_account",
		{
			...options(
				`${scope}口座を登録する。任意でWebと共通のprofileと確認済みMoneytreeの対応を指定。操作ごとに新しいidempotency_keyを指定し、再送時は同じ値を使う。実口座番号・銀行ログイン情報は入力しない。`,
				"write",
			),
			inputSchema: z
				.object({
					display_name: name.min(1),
					idempotency_key: z
						.string()
						.regex(/^[A-Za-z0-9_-]{8,128}$/)
						.optional(),
					profile: profile.optional(),
					moneytree: moneytree.optional(),
				})
				.strict(),
		},
		({ display_name, profile, moneytree, idempotency_key }) =>
			result(async () => {
				// Old clients rely on the unique Moneytree link. For unlinked accounts
				// without a key, replay an identical creation within this family.
				const scope = ["mcp:account", group, owner];
				const id = idempotency_key
					? await operationId([...scope, "key", idempotency_key])
					: moneytree
						? undefined
						: await operationId([...scope, "legacy", display_name, profile]);
				return service.createAccount(display_name, profile, moneytree, id);
			}),
	);
	server.registerTool(
		"list_accounts",
		{
			...options(`${scope}登録口座、分類、versionとMoneytreeの対応を一覧取得する。`),
			inputSchema: z.object({}).strict(),
		},
		() => result(() => service.listAccounts()),
	);
	server.registerTool(
		"record_balance",
		{
			...options(
				`${scope}口座に申告されたJPY残高を追記。負債は負の額。銀行確認済みとは扱わない。同一操作の再送には同じ冪等キー、訂正には新しいキーを使う。`,
				"write",
			),
			inputSchema: z
				.object({
					account_id: account,
					balance_yen: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
					as_of: date,
					idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
				})
				.strict(),
		},
		(args) => result(() => service.recordBalance(args)),
	);
	server.registerTool(
		"list_balance_history",
		{
			...options(
				"指定口座の基準日時による期間内の履歴。両端を含む。新しい順で最大100件、訂正も残る。",
			),
			inputSchema: z
				.object({
					account_id: account,
					from: date,
					to: date,
					limit: z.number().int().min(1).max(100).default(50),
				})
				.strict(),
		},
		(args) => result(() => service.history(args.account_id, args.from, args.to, args.limit)),
	);
	server.registerTool(
		"get_balance_summary",
		{
			...options(
				`${scope}集計対象口座でas_ofが最新の記録を合計。同時刻は保存順序sequenceの大きい訂正を優先。未記録と符号不一致（invalid=true）は除外。complete=falseなら注記を伝える。合計は整数円の10進文字列、有効な記録がなければnull。現在の実残高ではない。`,
			),
			inputSchema: z.object({}).strict(),
		},
		() => result(() => service.summary()),
	);
	server.registerTool(
		"set_moneytree_link",
		{
			...options(
				"家族口座とMoneytreeの対応を本人の承認後に設定。list_accountsのversionを使用。解除はmoneytreeをnullにする。競合時は再確認する。",
				"destructive",
			),
			inputSchema: z.strictObject({
				account_id: account,
				version: z.int().nonnegative(),
				moneytree: moneytree.nullable(),
			}),
		},
		({ account_id, version, moneytree }) =>
			result(() => service.setMoneytreeLink(account_id, version, moneytree)),
	);
	server.registerTool(
		"sync_moneytree_balances",
		{
			...options(
				"Moneytreeで取得した家族口座の整数円残高を一括追記。observed_atは取得日時、source_updated_atは判明した更新日時のみ。登録したMoneytree口座IDと金融機関キーが両方一致した口座だけ。日本時間の取得日ごとに1回。重複口座や曖昧な口座、取得失敗は送らない。partial・errorの場合は要確認。saved・already_savedは再送不要。",
				"write",
			),
			inputSchema: z.strictObject({
				observed_at: date,
				entries: z
					.array(
						z.strictObject({
							account_id: account,
							moneytree,
							account_currency: z
								.literal("JPY")
								.describe("取得元の口座通貨。外貨・不明は除外する。"),
							balance_yen: z.int(),
							source_updated_at: date.optional(),
						}),
					)
					.min(1)
					.max(20),
			}),
		},
		({ observed_at, entries }) =>
			result(() => service.syncMoneytree(observed_at, entries), syncResult),
	);
	server.registerTool(
		"propose_moneytree_household",
		{
			...options(
				"先月の銀行入出金から家計を自動集計。カード引落はcard_payment。未分類があれば確認待ち。手動補正済みの月は上書きしない。集計対象の通常預金の全連携口座を含める。利用明細はID・日本時間の日・符号付き整数円・分類だけ。摘要、名義、番号は禁止。曖昧な取引はunknown。",
				"write",
			),
			inputSchema: z.strictObject({
				month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
				observed_at: date,
				transaction_count: z
					.int()
					.min(1)
					.max(120)
					.describe("対象口座の取得漏れのない先月の取引総数。分割送信不可"),
				summary_yen: z
					.int()
					.nonnegative()
					.nullable()
					.describe("同期間・同口座だけの支出集計額。確認できなければnull。参考値で、加算しない。"),
				accounts: z
					.array(
						z.strictObject({
							account_id: account,
							moneytree: link,
							account_currency: z.literal("JPY"),
							transactions: z
								.array(
									z.strictObject({
										id: z.int().positive(),
										day: z.iso.date(),
										amount: z.int().describe("入金は正、出金は負"),
										kind: z.enum(flowTypes),
										purpose: z
											.enum(purposes)
											.optional()
											.describe("livingのみ。銀行直接払いの用途。判断できなければ省略。"),
									}),
								)
								.max(120),
						}),
					)
					.min(1)
					.max(20),
			}),
		},
		(args) => result(() => service.proposeHousehold(args)),
	);
	return server;
}
