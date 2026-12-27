import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { manageBalances } from "../../application/balances/manage-balances";
import { BalanceError, type BalanceRepository } from "../../application/ports/balances";

async function result(work: () => Promise<unknown>) {
	try {
		const data = { data: await work(), source: "user_reported", bank_verified: false };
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
function toolOptions(description: string, write = false) {
	return {
		description,
		annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false },
		_meta: { securitySchemes: [{ type: "oauth2" }] },
	};
}
export function registerBalanceTools(
	server: McpServer,
	repository: BalanceRepository,
	owner: string,
	allowWrite: boolean,
) {
	const scope = "家族共有の";
	const service = manageBalances(repository, owner);
	const account = z.string().uuid();
	const date = z.iso
		.datetime({ offset: true })
		.describe(
			"タイムゾーン必須のISO 8601日時。日付のみなら年・時刻・タイムゾーンを本人に確認する。",
		);
	if (allowWrite)
		server.registerTool(
			"create_account",
			{
				...toolOptions(
					`${scope}口座表示名を登録する。実口座番号・銀行ログイン情報は入力しない。`,
					true,
				),
				inputSchema: z.object({ display_name: z.string().trim().min(1).max(80) }).strict(),
			},
			(args) => result(() => service.createAccount(args.display_name)),
		);
	server.registerTool(
		"list_accounts",
		{ ...toolOptions(`${scope}登録口座を一覧取得する。`), inputSchema: z.object({}).strict() },
		() => result(() => service.listAccounts()),
	);
	if (allowWrite)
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
	return server;
}
