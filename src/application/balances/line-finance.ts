import { type Row, preview } from "../../../shared/card";
import { cardName, shiftMonth } from "../../domain/assets/spending";
import type { AssetPanel } from "../ports/assets";
import type { FinanceButton } from "../ports/quick-reply";
import { householdAnswer } from "./consult";
import { type Proposal, example, invalidCardName, previewHousehold, proposal } from "./line-input";

type Input = { rows: Row[]; card: string; ocr: boolean };
type Batch = Input & {
	type: "batch";
	cardId?: string | undefined;
	month: string;
	version: number;
	offset: number;
	rest: Row[];
	summary: string;
	canComplete: boolean;
	wasComplete: boolean;
};
export type Draft = Proposal | Batch | ({ type: "name"; finishMonth?: string } & Input);
type Action = FinanceButton["action"];
type Result = { text: string; draft?: Draft; actions?: [Action, string][] };
const cancel: [Action, string] = ["cancel", "キャンセル"];
const conflict =
	"別の更新があったため保存していません。最新の内容を確認してからやり直してください。";
const help = `${example}\n「先月の家計案」でMoneytreeの集計を確認できます。\nカードの利用明細はCSV・画像・PDFをそのまま送れます。画像とPDFはGeminiで読み取るので、番号や氏名は隠してください。`;
const jst = () => new Date(Date.now() + 32400000).toISOString().slice(0, 10);
function display(b: Batch, detail = false): Result {
	const actions: [Action, string][] = [];
	const page = detail || b.ocr ? b.rows.slice(b.offset, b.offset + 20) : [];
	const next = b.offset + page.length;
	if (b.rows.length && !b.wasComplete) actions.push(["save", "登録する"]);
	if (b.canComplete)
		actions.push(["complete", b.rows.length ? "月末まで確認して登録" : "この月を確認済みにする"]);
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
async function finishMonth(panel: AssetPanel, month: string, source?: string): Promise<Result> {
	const { cards: choices, current } = await panel.spending(month);
	const cards = choices.filter((c) => c.active);
	if (!cards.length || (!source && choices.length === 1)) return finish(current);
	if (!source && cards.length === 1)
		return finish((await panel.spending(month, cards[0]?.cardId)).current);
	const selected = cards.filter((c) => cardName(c.source) === cardName(source ?? ""));
	const id = selected.length === 1 && selected[0]?.cardId;
	if (id) return finish((await panel.spending(month, id)).current);
	return {
		text: `${month}のどのカードを確認済みにしますか？「カード名は〇〇」の形で送ってください。\n${cards.map((c) => c.source).join("、")}`,
		draft: { type: "name", finishMonth: month, rows: [], card: "", ocr: false },
		actions: [cancel],
	};
}
function finish(current: Awaited<ReturnType<AssetPanel["spending"]>>["current"]): Result {
	if (!current.entries.length || current.complete)
		return { text: current.complete ? "すでに確認済みです。" : "登録済みの明細がありません。" };
	return display({
		type: "batch",
		month: current.month,
		card: current.source,
		cardId: current.cardId,
		version: current.version,
		rows: [],
		offset: 0,
		rest: [],
		ocr: false,
		wasComplete: false,
		canComplete: true,
		summary: registered(current),
	});
}
function registered(current: Awaited<ReturnType<AssetPanel["spending"]>>["current"]) {
	return [
		current.month,
		current.source,
		"登録済み",
		current.entries.length,
		"件　合計",
		current.entries.reduce((sum, r) => sum + r.yen, 0).toLocaleString("ja-JP"),
		"円",
	].join(" ");
}
async function existingCard(panel: AssetPanel, month: string, source: string) {
	const data = await panel.spending(month);
	const matches = data.cards.filter((c) => cardName(c.source) === cardName(source));
	if (!matches.length)
		return {
			month,
			version: 0,
			cardId: "new",
			complete: false,
			source: cardName(source),
			entries: [],
		};
	if (matches.length !== 1) return null;
	if (data.cards.length === 1) return data.current;
	const { current } = await panel.spending(month, matches[0]?.cardId);
	return current.version ? current : null;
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
	const current = await existingCard(panel, month, input.card);
	if (!current) return { text: conflict };
	const incoming = input.rows.filter((r) => r.day.startsWith(month));
	const rest = input.rows.filter((r) => !r.day.startsWith(month));
	const base = {
		type: "batch" as const,
		month,
		version: current.version,
		card: current.source,
		cardId: current.cardId,
		ocr: input.ocr,
		rest,
		offset: 0,
		wasComplete: current.complete,
	};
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
		!rows.length && !current.complete ? registered(current) : "",
	]
		.filter(Boolean)
		.join("\n");
	return display({
		...base,
		summary,
		rows,
		canComplete: month < jst().slice(0, 7) && !repeated && (rows.length > 0 || !current.complete),
	});
}
async function advice(panel: AssetPanel) {
	const data = await panel.review();
	if (data.household[0]?.draft?.needsReview)
		return "先月の家計案があります。「先月の家計案」と送ると、金額を確認できます。";
	const review = data.review;
	if (review) return `今月の振り返り・${review.title}\n${review.reason}\n${review.action}`;
	return data.household[0]?.result ? householdAnswer(data) : "";
}
async function save(panel: AssetPanel, draft: Proposal | Batch, actor: string, complete: boolean) {
	if (draft.type === "change") {
		// A pending confirmation issued under the previous accounting rules has no basis flag.
		if (draft.change.type === "household" && typeof draft.change.fromBank !== "boolean")
			return "conflict";
		return panel.change(actor, draft.change);
	}
	if ((!draft.rows.length && !complete) || (complete && !draft.canComplete)) return "invalid";
	const { current } = await panel.spending(draft.month, draft.cardId);
	if (current.version !== draft.version) return "conflict";
	if (
		!draft.rows.length &&
		(!current.entries.length || current.complete || current.source !== draft.card)
	)
		return "invalid";
	return panel.saveSpending({
		...current,
		source: draft.card,
		cardId: draft.cardId,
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
	if (kind === "finish") return finishMonth(panel, shiftMonth(jst().slice(0, 7), -1));
	if (kind === "help") return { text: help };
	if (kind === "change" || kind === "draft") {
		const data = await panel.planning();
		const draft = kind === "draft" ? previewHousehold(data) : proposal(text, data, key, Date.now());
		if (typeof draft === "string") return { text: draft };
		return {
			text: `${draft.summary}\nこの内容で登録しますか？`,
			draft,
			actions: [["save", "登録する"], cancel],
		};
	}
	if (invalidCardName(text)) return { text: "カード番号を含まない短い呼び名で指定してください。" };
	if (old?.type === "name" && old.finishMonth) return finishMonth(panel, old.finishMonth, text);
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
		resume(old: Draft): Result {
			if (old.type === "batch") return display({ ...old, offset: 0 });
			if (old.type === "name")
				return {
					text: "前の明細のカード名を「カード名はPayPayカード」の形で指定してください。",
					draft: old,
					actions: [cancel],
				};
			return { text: old.summary, draft: old, actions: [["save", "登録する"], cancel] };
		},
		batch: (input: Input) => batch(panel, input),
		text: (kind: string, text: string, old: Draft | undefined, key: string) =>
			handleText(panel, kind, text, old, key),
		choose: (draft: Draft, action: Action, actor: string) =>
			handleChoice(panel, draft, action, actor),
	};
}

function savedMessage(draft: Proposal | Batch, action: Action) {
	if (draft.type === "batch" && !draft.rows.length)
		return "登録済みの明細を月末まで確認済みにしました。";
	return draft.type === "change"
		? "登録しました。"
		: `${draft.month}に${draft.rows.length}件を登録しました。${action === "complete" ? "月末まで確認済みです。" : "未確定です。先月分がそろったら「先月の明細はこれで全部」と送れます。"}`;
}
