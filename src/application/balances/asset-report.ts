import { merchantKey } from "../../domain/assets/spending";
import { monthlyDelta } from "../../domain/assets/summary";
import type { AssetPanel, AssetStore } from "../ports/assets";
import type { ReadTool } from "../ports/read-tools";
import { portfolio, reviewFor } from "./assets";
import { bankSummary, householdAnswer } from "./consult";
import { consult, questions } from "./consult";
import { adjacentMonths, reviewMonth } from "./review-month";
function mentioned(query: string, name: string) {
	const key = merchantKey(name);
	if (key.length < 2 || !/\p{L}/u.test(key)) return false;
	if (!/^[a-z0-9]+$/.test(key)) return query.includes(key);
	return query.split(/[^a-z0-9]+/).includes(key);
}
// Identify a possible source, not the intent or the answer. Never put the
// ledger, match text, or unchecked figures into the planner's instructions.
export async function mentionsRecordedShop(
	store: Pick<AssetStore, "spendingSummary">,
	text: string,
	at: number,
) {
	const month = reviewMonth(text, { at });
	if (!month) return false;
	const query = merchantKey(text);
	const rows = await store.spendingSummary(month, month, "available");
	return rows.some(
		(row) => row.month === month && row.totals.some(({ shop }) => mentioned(query, shop)),
	);
}
type Data = Awaited<ReturnType<AssetPanel["load"]>>;
const views = ["summary", "weekly", "updates", "goal", "liquidity", "breakdown"] as const;
type View = (typeof views)[number];

function yen(n: string | number) {
	return `${BigInt(n).toLocaleString("ja-JP")}円`;
}
function updates({ summary: s }: Data) {
	if (!s.count) return "集計対象の口座がありません。Webの「資産」で登録できます。";
	if (!s.pending.length) return `今月は全${s.count}口座を確認済みです。`;
	const names = s.pending
		.slice(0, 3)
		.map((name) =>
			Array.from(name.replace(/[\r\n\u2028\u2029]/g, " "))
				.slice(0, 30)
				.join(""),
		)
		.join("、");
	const rest = s.pending.length > 3 ? `ほか${s.pending.length - 3}件` : "";
	const invalid = s.invalid.length ? `（うち${s.invalid.length}件は資産・負債の符号を要確認）` : "";
	return `今月は${s.count}口座のうち${s.pending.length}件が未確認です${invalid}。\n${names}${rest}をWebで確認しませんか？`;
}
function goal({ settings, summary, progress }: Data) {
	const target = settings.goal;
	if (!target) return "純資産の目標はWebの「資産」で設定できます。";
	const expired = target.month < (summary.trend[0]?.month ?? "");
	const status = progress
		? `現在${progress.percent}%（${progress.remaining === "0" ? "目標額以上" : `あと${yen(progress.remaining)}`}）`
		: "全口座の今月分を確認すると進捗が分かります。";
	return `純資産の目標　${target.month}までに${yen(target.yen)}${expired ? "（期限経過）" : ""}\n${status}`;
}
function liquidityNote({ summary: s }: Data) {
	if (!s.trend[0]?.complete || s.ready === null)
		return "すぐ使える額は未確認です。Webで今月の残高と流動性を確認してください。";
	const partial = s.liquid.some((i) => i.name === "未確認");
	return `すぐ使える額　${yen(s.ready)}${partial ? "（流動性が未確認の分を除く）" : ""}\n支払い予定は差し引いていません。`;
}
function difference(value: string | null) {
	return value === null
		? "前月差は両月の全口座を確認後に表示します。"
		: `前月差　${BigInt(value) > 0 ? "+" : ""}${yen(value)}`;
}
function weeklyAnswer(week: Data["summary"]["weekly"]) {
	if (!week)
		return "集計対象のMoneytree連携口座がありません。家族全体の純資産は「家族の純資産は？」で確認できます。";
	const { current: c, previous: p, delta } = week;
	const comparison =
		delta === null
			? `同じ口座設定の記録がそろわないため、前週差はまだ分かりません。未確認は今回${c.missing}件、前週${p.missing}件です。`
			: `前週差　${BigInt(delta) > 0 ? "+" : ""}${yen(delta)}`;
	const partial = c.missing || c.unknown;
	return [
		`Moneytree連携分（現在の対象${week.count}口座）
${p.day} → ${c.day}（日本時間・日曜）`,
		comparison,
		c.net === null ? "" : `今回の合計（取得済み${c.count}口座）　${yen(c.net)}`,
		c.ready === null ? "" : `すぐ使える額${partial ? "（既知分）" : ""}　${yen(c.ready)}`,
		c.unknown ? `流動性が未確認の口座が${c.unknown}件あります。` : "",
		c.unverified || p.unverified ? "金融機関の更新日時が不明な分は取得時点の記録です。" : "",
		delta !== null ? "残高差には資金移動や評価額の変動も含まれます。" : "",
	]
		.filter(Boolean)
		.join("\n");
}
export function assetAnswer(data: Data, view: View) {
	const { summary: s, settings } = data;
	const current = s.trend[0];
	if (view === "weekly") return weeklyAnswer(s.weekly);
	if (view === "goal") return goal(data);
	if (view === "updates" || current?.net == null) return updates(data);
	if (view === "liquidity") return liquidityNote(data);
	const parts =
		view === "breakdown"
			? s.category.map((i) => `${i.name}　${yen(i.yen)}`)
			: [difference(s.delta), liquidityNote(data), settings.goal ? goal(data) : ""];
	return [
		`${current.month} 家族の純資産　${yen(current.net)}${current.complete ? "" : "（暫定）"}`,
		current.complete ? "" : "未更新分は前回額を使い、未記録・要訂正分は除いています。",
		`総資産　${yen(s.total)}\n負債　${yen(s.liability)}`,
		...parts,
		updates(data),
	]
		.filter(Boolean)
		.join("\n");
}
export function monthlyReport(data: Data, day: string) {
	if (!data.settings.report || !data.summary.count) return "";
	if (day.endsWith("-25"))
		return data.summary.pending.length
			? `今月の残高が未確認の口座が${data.summary.pending.length}件あります。月末までに資産画面で更新しませんか？`
			: "";
	if (day.endsWith("-15")) return assetAnswer(data, "summary");
	if (!day.endsWith("-01")) return "";
	const [, previous, prior] = data.summary.trend;
	if (!previous?.complete || previous.net === null) return updates(data);
	const delta = monthlyDelta(previous, prior);
	return [
		`先月の純資産　${yen(previous.net)}`,
		delta === null ? "先々月の確認がそろっていないため、前月差は未確定です。" : difference(delta),
		updates(data),
	].join("\n");
}

// The model selects a view only. Resolve amounts after the final stale-turn check.
import type { AssetResult } from "../../core/diagnostics";
export function assetQuery(
	panel: AssetPanel,
	select: (commit: () => Promise<string>) => void,
	latest: string,
	observe?: (result: AssetResult, target?: import("./review-month").MonthlyTarget) => void,
	context?: import("./review-month").ReviewContext,
): ReadTool {
	// An explicit pair can also be selected by the read planner when routing
	// left the user's goal open. Never infer a comparison from two dates alone.
	const comparison =
		context && adjacentMonths(latest, context.at) ? { ...context, compare: true } : undefined;
	return {
		name: "read_family_assets",
		answerOnly: "direct",
		description: `${comparison ? "2か月の支出比較・節約額にはcompare_periodsを選ぶ。" : ""}単独で結果を直接返信。実績と試算を区別。店別・月別カード明細と内訳spending、家計収支household、目的別確保額・配分allocation、積立配分・期末見込plan、変更後の月の積立余力が明示された試算はcapacity（差額は不可）。対象月は自動。口座残高summary、今月の口座更新状況updates、純資産目標goal、流動性liquidity、内訳breakdown、Moneytree前週比weekly。単発支出expense、積立増額extra。`,
		parametersJsonSchema: {
			type: "object",
			properties: {
				view: {
					type: "string",
					enum: [...views, ...questions, ...(comparison ? ["compare_periods"] : [])],
				},
			},
			required: ["view"],
			additionalProperties: false,
		},
		async read(args) {
			if (!args || Object.keys(args).length !== 1) throw Error("Invalid asset view");
			const view = views.find((v) => v === args.view);
			const question = questions.find((v) => v === args.view);
			if (view) select(async () => assetAnswer(await panel.load(), view));
			else if (comparison && args.view === "compare_periods")
				select(() => consult(panel, "spending", latest, observe, comparison));
			else if (question) select(() => consult(panel, question, latest, observe, context));
			else throw Error("Invalid asset view");
			return "家族の資産を確認します。";
		},
	};
}

function reportsDeadline(data: Data, day?: string) {
	return (
		!!day?.endsWith("-15") &&
		data.settings.goal?.month === day.slice(0, 7) &&
		data.summary.trend[0]?.net != null
	);
}

type AssetNotes = {
	report: string;
	budget: string;
	revision?: string;
	suggestion?: { key: string; message: string } | undefined;
	goalReported?: boolean;
};

const messages = {
	fund: "計画より遅れている積み立てがあります。期限の近い目標から、今の月額で間に合うか確認しませんか？",
	capacity: "直近2か月は積立余力が目安を下回りました。無理なく続けられる金額を確認しませんか？",
	spending: "先月のカード利用に増えた支出があります。予定どおりか振り返りませんか？",
};
async function weeklyReview(
	store: AssetStore,
	data: Data,
	report: string,
	day?: string,
	catchUp = false,
) {
	if (!day || report || !data.settings.weekly) return;
	const { summary, settings, progress } = data;
	const week = summary.weekly;
	if (week?.current.missing) return;
	const month = day.slice(0, 7);
	if (catchUp) {
		const { review } = await reviewFor(store, data.accounts, month);
		if (review) return { key: `review/${month}`, message: messages[review.topic] };
	}
	if (settings.goal?.month === month && progress && progress.remaining !== "0")
		return {
			key: `goal/${month}`,
			message: "純資産の目標期限は今月です。次の大きな支払いも含めて、目標を見直しませんか？",
		};
}
// The opt-in push includes aggregate amounts, never a shop, goal name or a transaction.
async function monthlyBrief(store: AssetStore, data: Data, day?: string) {
	if (!day) return "";
	let report = monthlyReport(data, day);
	if (!day.endsWith("-15") || !report) return report;
	const { review, funds, household } = await reviewFor(store, data.accounts, day.slice(0, 7));
	const last = household[0];
	if (last?.result || last?.draft)
		report = [report, householdAnswer({ funds, household }), bankSummary(last)]
			.filter(Boolean)
			.join("\n");
	if (!review)
		return funds.monthly === null
			? [report, "未確認の積み立てがあります。今月の配分を確認しませんか？"].join("\n")
			: report;
	return [report, messages[review.topic]].join("\n");
}
export function reportSource(store: AssetStore, clock = Date.now) {
	return {
		async enabled() {
			return (await store.settings()).report;
		},
		async notes(
			day: string | undefined,
			budget: boolean,
			monday?: string,
			catchUp = false,
		): Promise<AssetNotes> {
			const empty = { report: "", budget: "" };
			if (!day && !budget && !monday) return empty;
			const settings = await store.settings();
			if (!settings.report || (!day && !budget && !settings.weekly)) return empty;
			const data = await portfolio(store, clock(), settings);
			if (!data.summary.count) return empty;
			const report = await monthlyBrief(store, data, day);
			const suggestion = await weeklyReview(store, data, report, monday, catchUp);
			if ((await store.settings()).version !== settings.version) return empty;
			// Used in memory only to reject edits between selection and delivery.
			const revision = JSON.stringify([
				settings.version,
				data.accounts.map((a) => [a.id, a.version, a.head]),
			]);
			return {
				report,
				budget: budget ? liquidityNote(data) : "",
				revision,
				goalReported: reportsDeadline(data, day),
				suggestion,
			};
		},
	};
}
