import { shiftMonth } from "../../domain/assets/spending";
import { type Account, debt } from "../../domain/assets/value";
import type { AssetChange, AssetPanel } from "../ports/assets";
import { assistantPrefix } from "../prompts/identity";
type Data = Awaited<ReturnType<AssetPanel["planning"]>>;
type Change = Extract<AssetChange, { type: "fund" | "record" | "household" }>;
export type Proposal = { type: "change"; summary: string; change: Change };
export const example =
	"「先月の手取りは40万円、支出は32万円、元本返済は6万円」「生活口座の残高を15万円に更新」「生活口座から教育費に2万円積み立てて」のように送ってください。";
const householdForm =
	/^(?:家計[:、 ]*)?(先月|[12]\d{3}年(?:1[0-2]|0?[1-9])月)(?:の|は|[、 ]+)?(?:手取り(?:収入)?(?:が|は|を)?([\d.,]+(?:万円?|円)))?(?:[、, ]+|で)?(?:(?:消費)?支出(?:が|は|を)?([\d.,]+(?:万円?|円)))?(?:[、, ]*(?:ローン)?元本返済(?:が|は|を)?([\d.,]+(?:万円?|円)))?(?:を|で)?(?:記録して|登録して|記録|登録|だった)?$/;
const balanceForm =
	/^(.{1,80}?)の残高(?:は|を|が)?([\d.,]+(?:万円?|円))(?:に|で)?(?:更新|記録|登録)?(?:して)?$/;
const depositForm =
	/^(.{1,80}?)から(.{1,80}?)に([\d.,]+(?:万円?|円))(?:を)?(?:積み立て|積立|確保)(?:て|して)?$/;

export function invalidCardName(name: string) {
	return !name || name.length > 40 || /[\p{Cc}\p{Cf}]|\d{5}|(?:\d[\s-]?){8}/u.test(name);
}
function privateAssignment(text: string) {
	const field =
		/(?:残高|手取り(?:収入)?|(?:消費)?支出|元本返済)\s*(?:は|を|が|:)?\s*[¥￥]?[\d.,]+(?:\s*万?円?)?/u.exec(
			text,
		);
	if (!field) return false;
	const rest = text.slice(field.index + field[0].length);
	return !rest || /^(?:[、, ]|に?(?:変更|更新|登録|記録)|だった|です|でした)/u.test(rest);
}
// Only structured forms are allowed to bypass conversation routing.
export function financeText(raw: string) {
	let text = raw.normalize("NFKC").trim();
	const call = assistantPrefix(text);
	if (call) text = text.slice(call.length).replace(/^[、,!?:\s]+/, "");
	text = text.replace(/[。!]+$/, "").trim();
	const name = /^カード名(?:は|:)\s*(.+)$/s.exec(text)?.[1]?.trim();
	if (name && invalidCardName(name)) return { kind: "invalidName" as const, text: "" };
	if (name && !name.includes("?")) return { kind: "name" as const, text: name };
	// Preserve private assignments even if the units or spacing are invalid.
	if (privateAssignment(text)) return { kind: "change" as const, text };
	if (!/\d(?:万円?|円)/.test(text)) return;
	if (householdForm.test(text) || balanceForm.test(text) || depositForm.test(text))
		return { kind: "change" as const, text };
}
export function money(raw: string) {
	const value = raw.endsWith("万") ? `${raw}円` : raw;
	const m = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,4}))?(万)?円$/.exec(value);
	if (!m?.[1] || (m[2] && !m[3])) return;
	const yen =
		Number(m[1].replaceAll(",", "")) * (m[3] ? 10000 : 1) + Number((m[2] ?? "").padEnd(4, "0"));
	return Number.isSafeInteger(yen) ? yen : undefined;
}
const yen = (n: number | null) => (n === null ? "未入力" : `${n.toLocaleString("ja-JP")}円`);
function household(text: string, d: Data): Proposal | string | undefined {
	const m = householdForm.exec(text);
	if (!m?.[1] || !(m[2] || m[3] || m[4])) return;
	const month =
		m[1] === "先月"
			? shiftMonth(d.funds.month, -1)
			: m[1].replace(/年(\d+)月$/, (_, n: string) => `-${n.padStart(2, "0")}`);
	const old = d.household.find((r) => r.month === month);
	if (!old) return "終了した月を指定してください。過去の記録はWebの家計で確認できます。";
	if (old.draft?.needsReview && (!m[2] || !m[3] || !m[4]))
		return "Moneytreeの家計案があります。「先月の家計案」と送るか、Webの家計で修正してください。";
	const income = m[2] ? money(m[2]) : old.income;
	const consumption = m[3] ? money(m[3]) : old.consumption;
	const principal = m[4] ? money(m[4]) : (old.principal ?? null);
	if (income === undefined || consumption === undefined || principal === undefined) return example;
	return {
		type: "change",
		summary: `${month}の家族全体の家計\n手取り ${yen(old.income)} → ${yen(income)}\n消費支出 ${yen(old.consumption)} → ${yen(consumption)}\n元本返済 ${yen(old.principal ?? null)} → ${yen(principal)}\nカード引落と利息は支出に含め、元本は除きます。保存後はこの月を自動更新しません。`,
		change: {
			type: "household",
			month,
			version: old.version,
			fromBank: !!old.draft,
			income,
			consumption,
			principal,
		},
	};
}
function unique<T extends { name: string }>(rows: T[], name: string) {
	const hits = rows.filter((a) => a.name.normalize("NFKC") === name);
	return hits.length === 1 ? hits[0] : undefined;
}
function target({ id, head, version }: Account) {
	return { id, head, version };
}
function balance(text: string, d: Data, key: string, now: number): Proposal | string | undefined {
	const m = balanceForm.exec(text);
	if (!m?.[1] || !m[2]) return;
	const a = unique(d.accounts, m[1]);
	if (!a) return "口座を1つに特定できません。Webに登録した口座名で指定してください。";
	const latest = a.history[0];
	if (latest?.details?.fx || (latest?.details?.parts.length ?? 0) > 1)
		return "外貨や複数の内訳がある口座は、Webの口座画面で内訳も更新してください。";
	const value = money(m[2]);
	if (value === undefined) return example;
	const n = debt(a.profile) ? -value : value;
	const { category, plan, liquid } = latest?.details?.parts[0] ?? a.profile;
	return {
		type: "change",
		summary: `${a.name}の残高を追記\n${yen(latest?.yen ?? null)} → ${yen(n)}${a.linked ? "\nMoneytree連携口座に手動記録を追加します。" : ""}`,
		change: {
			type: "record",
			...target(a),
			at: new Date(now).toISOString(),
			key,
			yen: n,
			details: { fx: null, parts: [{ yen: n, category, plan, liquid }] },
		},
	};
}
function deposit(text: string, d: Data): Proposal | string | undefined {
	const m = depositForm.exec(text);
	if (!m?.[1] || !m[2] || !m[3]) return;
	const account = unique(d.accounts, m[1]);
	const g = unique(d.funds.goals, m[2]);
	if (!account || !g) return "登録済みの口座名と積み立ての目的をそれぞれ1つ指定してください。";
	const amount = money(m[3]);
	const free = d.funds.deposits.find((r) => r.id === account.id)?.free;
	if (!amount || free == null || amount > free)
		return "今月の残高と未配分の円預金をWebで確認してください。";
	const held = g.shares.reduce((n, s) => n + s.yen, 0);
	if (amount > g.yen - held) return "目標額を超えています。積み立て額を確認してください。";
	const current = g.shares.find((s) => s.id === account.id)?.yen ?? 0;
	const shares = [
		...g.shares.filter((s) => s.id !== account.id),
		{ id: account.id, yen: current + amount },
	];
	return {
		type: "change",
		summary: `${account.name}から${g.name}に${yen(amount)}を追加で確保\n合計 ${yen(held)} → ${yen(held + amount)}\n今月の配分を確認済みにします。送金は行いません。`,
		change: {
			type: "fund",
			version: d.funds.version,
			asOf: d.funds.month,
			close: false,
			goal: { id: g.id, name: g.name, month: g.month, yen: g.yen, shares },
			targets: d.accounts.filter((a) => shares.some((s) => s.id === a.id)).map(target),
		},
	};
}
export function proposal(text: string, data: Data, key: string, now: number) {
	return household(text, data) ?? balance(text, data, key, now) ?? deposit(text, data) ?? example;
}

export function previewHousehold(data: Data): Proposal | string {
	const row = data.household.find((r) => r.month === shiftMonth(data.funds.month, -1));
	const d = row?.draft;
	if (!row || !d)
		return row?.result ? "先月の家計は登録済みです。" : "先月の家計案はまだありません。";
	const summary = [
		`${row.month} Moneytreeの家計案（預金${d.accounts}口座、${d.count}件）`,
		`手取り ${yen(d.income)}（給与 ${yen(d.salary)}）`,
		`消費支出 ${yen(d.consumption)}（利息 ${yen(d.interest)}を含む）`,
		`ローン元本返済 ${yen(d.principal)}`,
		`銀行の直接払い ${yen(d.living)}・カード引落 ${yen(d.cardPayments)}。振替・投資など${d.excluded}件は除外しました。`,
		...(row.direct ?? []).map((g) => `・${g.name} ${yen(g.yen)}`),
		d.summary === null
			? ""
			: `参考・Moneytree支出集計 ${yen(d.summary)}（消費支出との差 ${yen(d.summaryGap)}。分類が異なる場合があります）`,
		d.unresolved
			? `要確認 ${d.unresolved}件（入金${yen(d.unknownIn)}、出金${yen(d.unknownOut)}）は未反映です。`
			: "",
		"現金・ほかの口座など、家族全体の金額に不足があればWebの家計で修正してください。",
	]
		.filter(Boolean)
		.join("\n");
	if (d.needsReview) return `${summary}\n明細と金額の確認後にWebで保存してください。`;
	return {
		type: "change",
		summary: `${summary}\n自動集計済みです。登録するとこの月の金額が固定されます。`,
		change: {
			type: "household",
			month: row.month,
			version: row.version,
			income: d.income,
			consumption: d.consumption,
			principal: d.principal,
			fromBank: true,
		},
	};
}
