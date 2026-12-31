import { confirmChange } from "../application/agent/approval-policy";
import type { TurnPlan } from "../application/agent/run-agent";
import type { Rule, RuleApproval, RuleRequest } from "../application/ports/memory-rule";
import { formatJst } from "../core/jst";
import { merchantKey, shiftMonth } from "../domain/assets/spending";
import { validPeriod } from "../domain/reminders/period";
import { priorRule, saveRule } from "../infrastructure/persistence/d1/memory-rules";
import { createReminderRepository } from "../infrastructure/persistence/d1/reminders";
import { collectionArea } from "./collection-area";

async function resolvePause(
	db: D1Database,
	group: string,
	input: RuleRequest,
): Promise<Rule | undefined> {
	const { from, through, target } = input;
	if (
		!through ||
		!validPeriod({ from, through }) ||
		through < formatJst(Date.now()).slice(0, 10) ||
		Date.parse(through) - Date.parse(from) > 365 * 86400000
	)
		return;
	if (input.effect === "collection") {
		const area = await collectionArea(db, group, from);
		if (!(await area.load())) return;
		return {
			kind: "pause",
			target: `collection/${area.suffix}`,
			label: "ごみ・資源（現在の地区の全品目）",
			from,
			through,
		};
	}
	if (input.effect !== "pause") return;
	const rows = (await createReminderRepository(db).active(group)).filter(
		(r) => r.kind !== "once" && r.title === target,
	);
	const entry = rows.length === 1 ? rows[0] : undefined;
	if (entry)
		return { kind: "pause", target: `reminder/${entry.id}`, label: entry.title, from, through };
}
function resolvePurpose(input: RuleRequest): Rule | undefined {
	const { from, through, category } = input;
	const target = merchantKey(input.target);
	const month = /^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/u;
	if (!month.test(from) || (through !== undefined && (!month.test(through) || through < from)))
		return;
	if (
		!category ||
		!/^[\p{L}\p{N}・ー＆& ]{1,24}$/u.test(category) ||
		category === "用途不明" ||
		!target ||
		/[\r\n]/u.test(target)
	)
		return;
	return {
		kind: "purpose",
		target,
		from: `${from}-01`,
		through: through
			? new Date(Date.parse(`${shiftMonth(through, 1)}-01`) - 86400000).toISOString().slice(0, 10)
			: "9999-12-31",
		label: category,
	};
}
export function describeRule(rule: Rule) {
	if (rule.kind === "pause")
		return `${rule.from}〜${rule.through}の「${rule.label}」をお休みにします。期間後は元の予定に戻ります。`;
	const period = rule.through === "9999-12-31" ? "以降" : `〜${rule.through.slice(0, 7)}`;
	return `${rule.from.slice(0, 7)}${period}の全カードで利用先「${rule.target}」と同じ表記の明細を「${rule.label}」に分類します。元の明細は変更しません。`;
}
export async function proposeRule(
	db: D1Database,
	group: string,
	source: string,
	input: RuleRequest,
): Promise<TurnPlan> {
	const rule =
		input.effect === "purpose" ? resolvePurpose(input) : await resolvePause(db, group, input);
	if (!rule)
		return {
			question: true,
			answer: "設定は変えていません。対象の名称と適用期間を確認できますか？",
		};
	const previous = await priorRule(db, group, rule);
	const description = describeRule(rule);
	return confirmChange(
		`${description}\n${previous ? "同じ開始日の設定を置き換え、" : ""}家族全員に適用しますか？`,
		{ type: "rule", source, rule, description, previous },
	);
}
export async function approveRule(
	db: D1Database,
	group: string,
	change: RuleApproval,
	now: number,
	current: () => boolean,
) {
	const { rule } = change;
	if (rule.kind === "pause") {
		const live = await resolvePause(db, group, {
			effect: rule.target.startsWith("collection/") ? "collection" : "pause",
			target: rule.label,
			from: rule.from,
			through: rule.through,
		});
		if (live?.target !== rule.target)
			return "対象の予定または地区が変わったため、設定していません。";
	}
	if (!current()) return "元の依頼が取り消されたため設定は変更していません。";
	return saveRule(db, group, change, now);
}
