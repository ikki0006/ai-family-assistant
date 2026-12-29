import { isDeepStrictEqual } from "node:util";
import { deliverBriefings } from "../../src/application/proactive/deliver";
import { linkPreparations } from "../../src/application/proactive/preparations";
import { candidates, chooseSuggestion } from "../../src/application/proactive/suggest";
import { defaults } from "../../src/domain/proactive/schedule";

const day = "2030-05-10";
const morning = Date.parse(`${day}T08:00:00+09:00`);
const extra = morning + 3600000;
const action = `${day}「架空の遠足」の持ち物を確認`;
const topic = {
	action,
	thread: "thread-ref",
	source: "source-ref",
	owner: null,
	at: morning - 7200000,
	revisitAt: null,
	version: 1,
};
const event = {
	title: "家族・架空の遠足",
	occurrence: "event-ref",
	start: `${day} 10:00`,
	endExclusive: `${day} 11:00`,
	allDay: false,
};
const slot = { day, kind: "morning" as const, key: "morning" };

async function prepare(text: string, events: (typeof event)[]) {
	const linked = await linkPreparations(
		[{ ...topic, action: text }],
		events,
		defaults,
		slot,
		morning,
		{
			observe: () => ({ changed: true, sequence: 1 }),
			recent: () => [{ id: "job-ref", goal: action }],
			fingerprint: async () => "moment-ref",
		},
	);
	return {
		matched: linked.matched,
		items: candidates(defaults, slot, morning, linked.topics, linked.events),
	};
}

export const preparations = [
	{
		id: "prepare.changed",
		expected: "日付と予定名が一意に一致したら、時刻変更と前のおしごとをまとめて1件だけ提案する",
		async check() {
			const { matched, items } = await prepare(action, [event]);
			let request = "";
			const { choice } = await chooseSuggestion(items, defaults, morning, {
				async generate(input) {
					request = JSON.stringify(input);
					return '{"index":0,"hint":"discuss"}';
				},
			});
			return (
				matched === true &&
				items.length === 1 &&
				choice?.kind === "topic" &&
				choice.topic.preparation?.changed === true &&
				choice.topic.preparation.work === "job-ref" &&
				request.length > 0 &&
				choice.message.includes("10:00") &&
				choice.message.includes("おしごと") &&
				!/(?:thread|event|moment|job|source)-ref/.test(request + choice.message)
			);
		},
	},
	{
		id: "prepare.ambiguous",
		expected: "同名の予定が複数なら以前のおしごとに結びつけず、通常の話題候補を残す",
		async check() {
			const { matched, items } = await prepare(action, [
				event,
				{ ...event, occurrence: "other-ref" },
			]);
			return (
				matched === false &&
				items.some((i) => i.kind === "topic" && !i.topic.preparation) &&
				items.filter((i) => i.kind === "calendar").length === 2
			);
		},
	},
	{
		id: "prepare.no-date",
		expected: "名前が同じでも日付の根拠がなければ予定と話題を結びつけない",
		async check() {
			const { matched, items } = await prepare("「架空の遠足」の持ち物を確認", [event]);
			return matched === false && items.some((i) => i.kind === "topic" && !i.topic.preparation);
		},
	},
];

// The send port records the requested delivery only. A missing candidate simulates
// a last-minute invalidation after selection, independent of the regular agenda.
async function deliver(at: number, response: string, outcome?: "stale" | "refused") {
	const trace: unknown[] = [];
	await deliverBriefings(
		at,
		{ load: async () => defaults, save: async () => false },
		{
			available: () => true,
			reserve(slot, _now, key, decision) {
				trace.push(["reserve", slot.kind, decision, !!key]);
				return outcome !== "refused";
			},
			skip(slot, _now, decision) {
				trace.push(["skip", slot.kind, decision]);
			},
			sent() {
				trace.push(["sent"]);
			},
		},
		(fn) => fn(),
		async (slot, p) => {
			const items = candidates(p, slot, at, [], [event]);
			const { choice, decision } = await chooseSuggestion(items, p, at, {
				async generate() {
					trace.push(["choose", items.length]);
					return response;
				},
			});
			return {
				decision,
				current: async () => true,
				candidate: () => (outcome === "stale" ? undefined : choice?.key),
				async send(_key, selected) {
					trace.push(["send", selected]);
				},
			};
		},
		() => at,
	);
	return trace;
}
const select = '{"index":0,"hint":"pack"}';
export const deliveries = [
	{
		id: "delivery.selected",
		expected: "対象の追加枠では選んだ提案を予約して一度だけ送る",
		async check() {
			return isDeepStrictEqual(await deliver(extra, select), [
				["choose", 1],
				["reserve", "extra", "selected", true],
				["send", true],
				["sent"],
			]);
		},
	},
	{
		id: "delivery.refused",
		expected: "予約が拒否されたら選択済みでも送信や配信完了の記録をしない",
		async check() {
			return isDeepStrictEqual(await deliver(extra, select, "refused"), [
				["choose", 1],
				["reserve", "extra", "selected", true],
			]);
		},
	},
	{
		id: "delivery.stale",
		expected: "送信前に失効した提案は取り下げ、定時のまとめだけを送る",
		async check() {
			return (
				isDeepStrictEqual(await deliver(morning, select, "stale"), [
					["choose", 1],
					["reserve", "morning", "stale", false],
					["send", false],
					["sent"],
				]) &&
				isDeepStrictEqual(await deliver(extra, select, "stale"), [
					["choose", 1],
					["skip", "extra", "stale"],
				])
			);
		},
	},
	{
		id: "delivery.declined",
		expected: "AIが見送った追加提案は配信枠を予約せず、見送りを記録する",
		async check() {
			return isDeepStrictEqual(await deliver(extra, '{"index":null}'), [
				["choose", 1],
				["skip", "extra", "declined"],
			]);
		},
	},
	{
		id: "delivery.invalid",
		expected: "判定不能の追加提案を送らず、見送りと別に記録する",
		async check() {
			return isDeepStrictEqual(await deliver(extra, '{"index":99}'), [
				["choose", 1],
				["skip", "extra", "failed"],
			]);
		},
	},
];
