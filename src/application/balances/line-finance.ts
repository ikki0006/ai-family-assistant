import { type Row, preview } from "../../../shared/card";
import { shiftMonth } from "../../domain/assets/spending";
import type { AssetPanel } from "../ports/assets";
import type { FinanceButton } from "../ports/quick-reply";
import { type Proposal, example, proposal } from "./line-input";

type Input = { rows: Row[]; card: string; ocr: boolean };
type Batch = Input & {
	type: "batch";
	month: string;
	version: number;
	offset: number;
	rest: Row[];
	summary: string;
	canComplete: boolean;
	wasComplete: boolean;
};
export type Draft = Proposal | Batch | ({ type: "name" } & Input);
type Action = FinanceButton["action"];
type Result = { text: string; draft?: Draft; actions?: [Action, string][] };
const cancel: [Action, string] = ["cancel", "キャンセル"];
const conflict =
	"別の更新があったため保存していません。最新の内容を確認してからやり直してください。";
const help = `${example}\nカードの利用明細はCSV・画像・PDFをそのまま送れます。画像とPDFはGeminiで読み取るので、番号や氏名は隠してください。`;
const jst = () => new Date(Date.now() + 32400000).toISOString().slice(0, 10);
function display(b: Batch, detail = false): Result {
	const actions: [Action, string][] = [];
	const page = detail || b.ocr ? b.rows.slice(b.offset, b.offset + 20) : [];
	const next = b.offset + page.length;
	if (b.rows.length) {
		if (!b.wasComplete) actions.push(["save", "登録する"]);
		if (b.canComplete) actions.push(["complete", "月末まで確認して登録"]);
	}
	if (next < b.rows.length) actions.push(["detail", page.length ? "続きを見る" : "詳細を見る"]);
	if (b.rest.length) actions.push(["skip", "この月を飛ばす"]);
	if (!actions.length) return { text: b.summary };
	return rendered(b, page, next, actions);
}
function rendered(b: Batch, page: Row[], next: number, actions: [Action, string][]): Result {
	const lines = page.map((r) => `${r.day}　${r.shop}　${r.yen.toLocaleString("ja-JP")}円`);
	return {
		text: [
			b.summary,
			...lines,
			b.ocr ? "AIの読み取り結果です。日付・店舗・金額を原本と照合してください。" : "",
			b.canComplete ? "月末までの全明細がそろった場合だけ確認済みにしてください。" : "",
			b.rest.length ? "ほかの利用月も続けて確認できます。" : "",
		]
			.filter(Boolean)
			.join("\n"),
		draft: { ...b, offset: next },
		actions: [...actions, cancel],
	};
}
function validate(input: Input) {
	if (
		!input.rows.length ||
		input.rows.length > 1000 ||
		input.rows.some(
			(r) =>
				r.day > jst() || r.day < "1000-01-01" || /[\p{Cc}\p{Cf}]|(?:\d[ -]?){12}/u.test(r.shop),
		)
	)
		return "日付・利用先・件数を確認してください。保存していません。";
}
async function batch(panel: AssetPanel, input: Input): Promise<Result> {
	const message = validate(input);
	if (message) return { text: message };
	if (!input.card)
		return {
			text: "カードの呼び名を「カード名はPayPayカード」のように送ってください。番号は不要です。",
			draft: { ...input, type: "name" },
			actions: [cancel],
		};
	const month = input.rows.map((r) => r.day.slice(0, 7)).sort()[0] ?? "";
	const { current } = await panel.spending(month);
	const incoming = input.rows.filter((r) => r.day.startsWith(month));
	const rest = input.rows.filter((r) => !r.day.startsWith(month));
	const base = {
		type: "batch" as const,
		month,
		version: current.version,
		card: input.card,
		ocr: input.ocr,
		rest,
		offset: 0,
		wasComplete: current.complete,
	};
	if (current.entries.length && current.source !== input.card)
		return display({
			...base,
			rows: [],
			canComplete: false,
			summary: `${month}は別のカードが登録済みです。1か月に1枚までのため追加できません。`,
		});
	const items = preview(
		current.entries.map((r) => ({ ...r, include: true, duplicate: false })),
		incoming,
	).slice(current.entries.length);
	const rows = items
		.filter((r) => r.include)
		.map(({ key, shop, day, yen }) => ({ key, shop, day, yen }));
	const total = rows.reduce((n, r) => n + r.yen, 0);
	const repeated = items.length - rows.length;
	if (current.complete && repeated)
		return display({
			...base,
			rows: [],
			canComplete: false,
			summary: `${month}は確認済みです。重複候補があるためWebで確認してください。`,
		});
	const summary = [
		`${month}　${input.card}`,
		`追加 ${rows.length}件　合計 ${total.toLocaleString("ja-JP")}円`,
		`登録済み・同一ID ${incoming.length - items.length}件、同日同額の候補 ${repeated}件を除外`,
		repeated ? "重複候補はWebでCSVを開いて確認してください。" : "",
		!rows.length ? "追加はありません。" : "",
	]
		.filter(Boolean)
		.join("\n");
	return display({ ...base, summary, rows, canComplete: month < jst().slice(0, 7) && !repeated });
}
async function advice(panel: AssetPanel, manual = false) {
	const data = await panel.web();
	const review = data.review;
	if (review) return `今月の振り返り・${review.title}\n${review.reason}\n${review.action}`;
	const last = data.household.find((r) => r.month === shiftMonth(data.funds.month, -1))?.result;
	if (!last)
		return manual
			? "先月の手取りと消費支出を教えてください。家計の収支と積み立ての余裕を確認できます。"
			: "";
	return `先月の家計収支は${last.savings.toLocaleString("ja-JP")}円です。${last.rate === null ? "" : `貯蓄率は${last.rate}%です。`}`;
}
async function save(panel: AssetPanel, draft: Proposal | Batch, actor: string, complete: boolean) {
	if (draft.type === "change") return panel.change(actor, draft.change);
	if (!draft.rows.length || (complete && !draft.canComplete)) return "invalid";
	const { current } = await panel.spending(draft.month);
	if (current.version !== draft.version) return "conflict";
	return panel.saveSpending({
		...current,
		source: draft.card,
		entries: [...current.entries, ...draft.rows],
		complete,
	});
}
async function handleText(
	panel: AssetPanel,
	kind: string,
	text: string,
	old: Draft | undefined,
	key: string,
): Promise<Result> {
	if (kind === "help") return { text: help };
	if (kind === "review") return { text: await advice(panel, true) };
	if (kind === "change") {
		const draft = proposal(text, await panel.web(), key, Date.now());
		if (typeof draft === "string") return { text: draft };
		return {
			text: `${draft.summary}\nこの内容で登録しますか？`,
			draft,
			actions: [["save", "登録する"], cancel],
		};
	}
	if (!text || /[\p{Cc}\p{Cf}]|\d{5}|(?:\d[ -]?){8}/u.test(text))
		return { text: "カード番号を含まない短い呼び名で指定してください。" };
	return old?.type === "name"
		? batch(panel, { ...old, card: text })
		: { text: "先に明細を送ってください。" };
}
async function handleChoice(
	panel: AssetPanel,
	draft: Draft,
	action: Action,
	actor: string,
): Promise<Result> {
	if (action === "cancel") return { text: "キャンセルしました。未登録分は保存していません。" };
	if (draft.type === "name") return { text: "再度送ってください。" };
	if (draft.type === "batch" && action === "detail") return display(draft, true);
	let text = "この月は追加していません。";
	if (action !== "skip") {
		const status = await save(panel, draft, actor, action === "complete");
		if (status !== "ok")
			return {
				text:
					status === "conflict"
						? conflict
						: "保存できませんでした。最新の口座残高と入力内容を確認してください。",
			};
		text = savedMessage(draft, action);
	}
	return afterSave(panel, draft, action, text);
}
async function afterSave(
	panel: AssetPanel,
	draft: Proposal | Batch,
	action: Action,
	text: string,
): Promise<Result> {
	if (draft.type === "batch" && draft.rest.length) {
		const next = await batch(panel, { ...draft, rows: draft.rest }).catch(() => ({
			text: "次の月の明細を確認できませんでした。",
		}));
		return { ...next, text: `${text}\n\n${next.text}` };
	}
	const note = action === "skip" ? "" : await advice(panel).catch(() => "");
	return { text: [text, note].filter(Boolean).join("\n\n") };
}
export function lineFinance(panel: AssetPanel) {
	return {
		batch: (input: Input) => batch(panel, input),
		text: (kind: string, text: string, old: Draft | undefined, key: string) =>
			handleText(panel, kind, text, old, key),
		choose: (draft: Draft, action: Action, actor: string) =>
			handleChoice(panel, draft, action, actor),
	};
}

function savedMessage(draft: Proposal | Batch, action: Action) {
	return draft.type === "change"
		? "登録しました。"
		: `${draft.month}に${draft.rows.length}件を登録しました。${action === "complete" ? "月末まで確認済みです。" : "未確定です。"}`;
}
