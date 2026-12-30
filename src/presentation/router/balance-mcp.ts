import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { manageBalances } from "../../application/balances/manage-balances";
import { BalanceError, type BalanceRepository } from "../../application/ports/balances";
import { name, profile } from "./asset-profile";

async function result(work: () => Promise<unknown>) {
	try {
		const data = { data: await work(), bank_verified: false };
		return {
			content: [{ type: "text" as const, text: JSON.stringify(data) }],
			structuredContent: data,
		};
	} catch (error) {
		return {
			isError: true,
			content: [
				{
					type: "text" as const,
					text: error instanceof BalanceError ? error.message : "balance_operation_failed",
				},
			],
		};
	}
}
function toolOptions(description: string, write = false, destructiveHint = false) {
	return {
		description,
		annotations: { readOnlyHint: !write, destructiveHint, openWorldHint: false },
		_meta: { securitySchemes: [{ type: "oauth2" }] },
	};
}
export function registerBalanceTools(
	server: McpServer,
	repository: BalanceRepository,
	owner: string,
) {
	const scope = "家族共有の";
	const service = manageBalances(repository, owner);
	const moneytree = z.strictObject({
		institution_entity_key: z
			.string()
			.trim()
			.min(1)
			.max(100)
			.regex(/^[a-zA-Z0-9_.-]+$/),
		account_nickname: name
			.min(1)
			.refine((x) => !/[0-9]{6}/.test(x.normalize("NFKC").replace(/[\s-]/g, "")))
			.describe("本人が設定した一意な口座の愛称。口座番号・ログイン情報は不可。"),
	});
	const account = z.string().uuid();
	const date = z.iso
		.datetime({ offset: true })
		.describe(
			"タイムゾーン必須のISO 8601日時。日付のみなら年・時刻・タイムゾーンを本人に確認する。",
		);
	server.registerTool(
		"create_account",
		{
			...toolOptions(
				`${scope}口座を登録する。任意でWebと共通のprofileと確認済みMoneytreeの対応を指定。再送前はlist_accountsで確認。実口座番号・銀行ログイン情報は入力しない。`,
				true,
			),
			inputSchema: z
				.object({
					display_name: name.min(1),
					profile: profile.optional(),
					moneytree: moneytree.optional(),
				})
				.strict(),
		},
		(args) => result(() => service.createAccount(args.display_name, args.profile, args.moneytree)),
	);
	server.registerTool(
		"list_accounts",
		{
			...toolOptions(`${scope}登録口座、分類、versionとMoneytreeの対応を一覧取得する。`),
			inputSchema: z.object({}).strict(),
		},
		() => result(() => service.listAccounts()),
	);
	server.registerTool(
		"record_balance",
		{
			...toolOptions(
				`${scope}口座に申告されたJPY残高を追記。負債は負の額。銀行確認済みとは扱わない。同一操作の再送には同じ冪等キー、訂正には新しいキーを使う。`,
				true,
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
			...toolOptions(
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
			...toolOptions(
				`${scope}集計対象口座でas_ofが最新の記録を合計。同時刻は保存順序sequenceの大きい訂正を優先。未記録と符号不一致（invalid=true）は除外。complete=falseなら注記を伝える。合計は整数円の10進文字列、有効な記録がなければnull。現在の実残高ではない。`,
			),
			inputSchema: z.object({}).strict(),
		},
		() => result(() => service.summary()),
	);
	server.registerTool(
		"set_moneytree_link",
		{
			...toolOptions(
				"家族口座とMoneytreeの対応を本人の承認後に設定。list_accountsのversionを使用。解除はmoneytreeをnullにする。競合時は再確認する。",
				true,
				true,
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
			...toolOptions(
				"Moneytreeで取得した家族口座の整数円残高を一括追記。observed_atは取得日時、source_updated_atは判明した更新日時のみ。登録済みの組だけ。日本時間の取得日ごとに1回。重複口座や曖昧な口座、取得失敗は送らない。口座ごとにsaved・already_saved以外は要確認。",
				true,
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
		({ observed_at, entries }) => result(() => service.syncMoneytree(observed_at, entries)),
	);
	return server;
}
